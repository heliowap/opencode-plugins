import { dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from "node:path";
import { record } from "./record.ts";

export type Resolution =
  | {
      status: "ready";
      projectRoot: string;
      targetDirectory: string;
      skillDirectory: string;
      launcher: string;
    }
  /** `quiet` marks the ordinary project the plugin is not meant for. */
  | { status: "inactive"; reason: string; quiet: boolean };

export type Choice = { target: string } | { reason: string; quiet: boolean };
export type Options = { targetDirectory?: string; skillDirectory?: string };

export const documents = ["PRODUCT.md", "DESIGN.md"];
export const noDocuments = "no PRODUCT.md or DESIGN.md at the project root or in a declared workspace";

export const inactive = (reason: string, quiet = false): Resolution => ({
  status: "inactive",
  reason,
  quiet,
});

/** The official launcher is a POSIX script. */
export const unsupported = (platform: string) =>
  platform === "win32"
    ? inactive("Windows is not supported: the official launcher is a POSIX script", true)
    : undefined;

/** Every tool call reads the whole target, so it is never one of these two. */
export const refused = (target: string, home: string | undefined) =>
  target === home || target === parse(target).root
    ? inactive("refusing to watch the home directory or the filesystem root")
    : undefined;

/** Nothing when the text is not JSON. */
export function parseManifest(text: string): { manifest: unknown } | undefined {
  try {
    return { manifest: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export function parseOptions(value: unknown): { options: Options } | { reason: string } {
  const given = record(value) ? value : {};
  const options: Options = {};
  for (const name of ["targetDirectory", "skillDirectory"] as const) {
    const option = given[name];
    if (option === undefined) continue;
    if (typeof option !== "string" || !option)
      return { reason: `option ${name} must be a non-empty string` };
    options[name] = option;
  }
  return { options };
}

export function within(root: string, path: string) {
  const rest = relative(root, path);
  return !isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`);
}

/** `from` and every directory above it, up to and including `to`. */
export function upward(from: string, to: string) {
  const directories = [from];
  for (let at = from; at !== to && within(to, dirname(at)); at = dirname(at))
    directories.push(dirname(at));
  return directories;
}

export function expandPath(value: string, base: string, home: string) {
  return value === "~" || value.startsWith("~/")
    ? join(home, value.slice(2))
    : resolve(base, value);
}

/** The manifest's workspace patterns, as globs for the `package.json` of each workspace. */
export function workspaceGlobs(manifest: unknown) {
  const declared = record(manifest) ? manifest.workspaces : undefined;
  const listed = record(declared) && !Array.isArray(declared) ? declared.packages : declared;
  const patterns = Array.isArray(listed)
    ? listed.filter((pattern): pattern is string => typeof pattern === "string" && pattern !== "")
    : [];
  const manifestOf = (pattern: string) => posix.join(pattern, "package.json");
  const staysInside = (pattern: string) =>
    !posix.isAbsolute(pattern) && !posix.normalize(pattern).split("/").includes("..");
  return {
    include: patterns
      .filter((pattern) => !pattern.startsWith("!") && staysInside(pattern))
      .map(manifestOf),
    exclude: [
      "**/node_modules",
      "**/node_modules/**",
      ...patterns
        .filter((pattern) => pattern.startsWith("!"))
        .map((pattern) => manifestOf(pattern.slice(1))),
    ],
  };
}

type Documented = {
  root: string;
  location: string;
  workspaces: string[];
  rootDocumented: boolean;
};

export function selectTarget({ root, location, workspaces, rootDocumented }: Documented): Choice {
  const around = workspaces
    .filter((workspace) => within(workspace, location))
    .sort((a, b) => b.length - a.length)[0];
  const target = around ?? (workspaces.length === 1 ? workspaces[0] : undefined);
  if (target) return { target };
  if (workspaces.length > 1) {
    const names = workspaces.map((workspace) => relative(root, workspace)).sort();
    return {
      reason: `${names.length} documented workspaces (${names.join(", ")}): set the targetDirectory option or start OpenCode inside one`,
      quiet: false,
    };
  }
  if (rootDocumented) return { target: root };
  return {
    reason: noDocuments,
    quiet: true,
  };
}

type Folders = {
  projectRoot: string;
  target: string;
  home: string;
  env: Record<string, string | undefined>;
};

/** Where OpenCode and the Impeccable installer put skills, nearest first. */
export function skillCandidates({ projectRoot, target, home, env }: Folders) {
  const name = "skills/impeccable";
  const config =
    env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
  return [
    ...upward(target, projectRoot).flatMap((directory) =>
      [".opencode", ".agents", ".claude"].map((folder) => join(directory, folder, name)),
    ),
    join(config, name),
    join(home, ".agents", name),
    join(home, ".claude", name),
  ];
}
