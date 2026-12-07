import { extname } from "node:path";
import type { Call, Completed, Events, SessionEvents } from "./host.ts";

export type Snapshot = ReadonlyMap<string, string>;
export type Change = { path: string; original: string | null; content: string };

/** How long one tool call, final pass or context refresh may spend, waiting in the queue included. */
export const budgetMilliseconds = 5_000;

export const writers = new Set(["edit", "write", "patch", "shell"]);

const extensions = new Set([
  ".tsx",
  ".jsx",
  ".html",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".vue",
  ".svelte",
  ".astro",
  ".ts",
  ".js",
]);
const skipped = new Set([
  // Dependencies and build output.
  ...["node_modules", "dist", "build", "out", "coverage"],
  // Version control, caches and framework output.
  ...[".git", ".hg", ".svn", ".cache", ".turbo", ".nx", ".parcel-cache", ".yarn", ".pnpm-store"],
  ...[".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".docusaurus", ".angular", ".expo"],
  ...[".vercel", ".netlify", ".wrangler"],
  // Agent tooling, where skills and plugins are installed: the official release's own list.
  ...[".impeccable", ".agent", ".agents", ".claude", ".codex", ".cursor", ".devin", ".dsh"],
  ...[".gemini", ".github", ".grok", ".hermes", ".kiro", ".omp", ".opencode", ".pi", ".qoder"],
  ...[".rovodev", ".trae", ".trae-cn", ".veto", ".vibe"],
]);

export const isSource = (path: string) => extensions.has(extname(path));

/** Other hidden folders, such as `.storybook` or `.vitepress/theme`, hold sources. */
export const isSkipped = (directory: string, parent: string) =>
  skipped.has(directory) || (directory === "cache" && parent === ".vitepress");

export function changes(before: Snapshot, after: Snapshot): Change[] {
  return [...after].flatMap(([path, content]) => {
    const original = before.get(path) ?? null;
    return original === content ? [] : [{ path, original, content }];
  });
}

/**
 * Whether a `read` came from one of these sources. The path is as the model wrote it, relative to a
 * session directory the plugin cannot see, so only the returned text confirms which file it was.
 * `exact` is the canonical form of an absolute path.
 */
export function cameFrom(files: Snapshot, named: string, exact: string | undefined, text: string) {
  const tail = `/${named.replace(/^(?:\.\.\/)+/, "")}`;
  return [...files].some(
    ([path, content]) =>
      (exact ? path === exact : path.endsWith(tail)) &&
      (content.includes(text) || content.replaceAll("\r\n", "\n").includes(text)),
  );
}

// Providers number their own calls, so a call ID alone can repeat across sessions.
export const callKey = (call: Call) => `${call.sessionID}/${call.id}`;

export function backgroundShellID(event: Events["execute.after"]) {
  if (event.tool !== "shell" || event.status !== "completed") return undefined;
  const { status, shellID } = event.result.metadata ?? {};
  return status === "running" && typeof shellID === "string" ? shellID : undefined;
}

/**
 * One final-pass continuation per prompt. The session's own subagent or Code Mode job wakes it
 * again, so the turn is not over while one runs.
 */
export const takesFinalPass = (
  { sessionID, background }: SessionEvents["experimental.idle"],
  prompt: { continued: boolean },
) =>
  !prompt.continued &&
  !background.some(
    (job) => job.sessionID === sessionID && (job.kind === "subagent" || job.kind === "codemode"),
  );

// The final pass scans only the first 20 files it knows for a session, without saying so.
const finalPassFiles = 20;

/** Of the recorded files, those past the cap that this session still waits to have reviewed. */
export const leftOut = (recorded: string[], unreviewed: ReadonlySet<string>) =>
  recorded.slice(finalPassFiles).filter((path) => unreviewed.has(path));

export function withReports(result: Completed["result"], reports: string[]): Completed["result"] {
  const output: unknown = result.output;
  const original =
    result.content ?? (typeof output === "string" ? output : JSON.stringify(output));
  const content =
    typeof original === "string" ? [{ type: "text" as const, text: original }] : (original ?? []);
  return {
    ...result,
    content: [...content, ...reports.map((text) => ({ type: "text" as const, text }))],
  };
}
