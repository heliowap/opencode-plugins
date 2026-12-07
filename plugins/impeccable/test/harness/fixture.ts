import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import plugin, { type Events, type SessionEvents } from "../../src/index.ts";
import { engineHome, officialSkill } from "./skill.ts";

type Context = Parameters<typeof plugin.setup>[0];
export type Admission = Parameters<Context["session"]["synthetic"]>[0];
export type Result = Extract<Events["execute.after"], { status: "completed" }>["result"];
export type Options = {
  tool?: string;
  id?: string;
  sessionID?: string;
  codemode?: boolean;
  status?: "completed" | "error";
  input?: unknown;
  result?: Result;
};
type Job = SessionEvents["experimental.idle"]["background"][number];
type Hooks = { [Name in keyof Events]?: (event: Events[Name]) => Promise<void> };
type SessionHooks = {
  [Name in keyof SessionEvents]?: (event: SessionEvents[Name]) => Promise<void>;
};

const binaries = join(engineHome, "bin");

export const badPage = `<h1 style="background:linear-gradient(90deg,red,blue);background-clip:text;color:transparent">Probe</h1>`;
export const editedPage = badPage.replace("Probe", "Edited");
export const flawedStyle = ".card{border-left:4px solid #6366f1;border-radius:12px}\n";
export const productDoc = "# Fixture\n\n## Platform\n\nweb";
export const designDoc = "# Design System\n\n## Overview\n\nCalm and dense.";
export const scanned = `printf '%s' '{"hookSpecificOutput":{"additionalContext":"SCANNED"}}'`;
const undocumented = `printf 'x\\n\\n---\\n\\nRESOLVED_CONTEXT:\\n{"productPath":null,"designPath":null}\\n'`;

export async function put(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

function eventChannel() {
  type Deleted = { data: { sessionID: string } };
  type Delivery = { event: Deleted; done(): void };
  let waiting: ((delivery: Delivery | undefined) => void) | undefined;
  return {
    async *subscribe(signal: AbortSignal) {
      while (!signal.aborted) {
        let abort: (() => void) | undefined;
        const delivery = await new Promise<Delivery | undefined>((resolve) => {
          waiting = resolve;
          abort = () => resolve(undefined);
          signal.addEventListener("abort", abort, { once: true });
        });
        if (abort) signal.removeEventListener("abort", abort);
        if (!delivery) break;
        try {
          yield delivery.event;
        } finally {
          delivery.done();
        }
      }
    },
    publish(this: void, event: Deleted) {
      return new Promise<void>((resolve) => {
        if (!waiting) throw new Error("Lifecycle subscriber is not ready");
        const deliver = waiting;
        waiting = undefined;
        deliver({ event, done: resolve });
      });
    },
  };
}

export function edited(): Result {
  return {
    content: "File edited",
    output: {},
    metadata: { files: [{ file: "apps/web/src/view.html", status: "modified" }] },
  };
}

export function fixture() {
  let hooks: Hooks;
  let sessionHooks: SessionHooks;
  let deleted: (sessionID: string) => Promise<void>;
  let dispose: () => Promise<void>;
  const nothing = async () => {};
  let calls = 0;

  const world = {
    root: "",
    app: "",
    file: "",
    options: {} as Record<string, unknown>,
    location: ".",
    /** The version `useLauncher`'s stand-in reports. */
    engineVersion: "0.1.36",
    registered: [] as string[],
    subscriptions: 0,
    admissions: [] as Admission[],
    admissionFailures: 0,
    stored: new Map<string, unknown>(),
    storageBroken: false,
    entries: new Map<string, Map<string, string>>(),
    entriesBroken: false,
    order: [] as string[],

    async load() {
      hooks = {};
      sessionHooks = {};
      const lifecycle = eventChannel();
      deleted = (sessionID) => lifecycle.publish({ data: { sessionID } });
      const storage = () => {
        if (world.storageBroken) throw new Error("PRIVATE_STORAGE_ERROR");
        return world.stored;
      };
      const entries = (sessionID: string) => {
        if (world.entriesBroken) throw new Error("PRIVATE_ENTRY_ERROR");
        const known = world.entries.get(sessionID) ?? new Map<string, string>();
        world.entries.set(sessionID, known);
        return known;
      };
      world.registered = [];
      world.subscriptions = 0;
      const cleanup = await plugin.setup({
        options: world.options,
        location: {
          directory: join(world.root, world.location),
          project: { directory: world.root },
        },
        storage: {
          get: async (key) => storage().get(key),
          set: async (key, value) => storage().set(key, value),
          remove: async (key) => storage().delete(key),
        },
        tool: {
          hook: async (name, callback) => {
            world.registered.push(`tool ${name}`);
            Object.assign(hooks, { [name]: callback });
          },
        },
        session: {
          hook: async (name, callback) => {
            world.registered.push(`session ${name}`);
            Object.assign(sessionHooks, { [name]: callback });
          },
          synthetic: async (input) => {
            world.order.push("report");
            world.admissions.push(input);
            if (world.admissionFailures-- > 0) throw new Error("PRIVATE_ADMISSION_ERROR");
          },
          instructions: {
            entry: {
              list: async ({ sessionID }) => [...entries(sessionID).keys()].map((key) => ({ key })),
              put: async ({ sessionID, key, value }) => {
                world.order.push("context");
                entries(sessionID).set(key, value);
              },
              remove: async ({ sessionID, key }) => entries(sessionID).delete(key),
            },
          },
        },
        event: {
          subscribe: ({ signal }) => {
            world.subscriptions += 1;
            return lifecycle.subscribe(signal);
          },
        },
      });
      dispose = cleanup ?? nothing;
    },

    dispose: () => dispose(),

    async reload() {
      await dispose();
      await world.load();
    },

    deleteSession: (sessionID: string) => deleted(sessionID),

    async open(options: Options = {}) {
      const started = {
        tool: options.tool ?? "edit",
        id: options.id ?? `call_${++calls}`,
        sessionID: options.sessionID ?? "ses_test",
      };
      await hooks["execute.before"]?.(started);
      return async () => {
        const codemode = options.codemode ?? false;
        const result = options.result ?? edited();
        const call = { ...started, codemode, input: options.input ?? {} };
        const event: Events["execute.after"] =
          options.status === "error"
            ? { ...call, status: "error" }
            : { ...call, status: "completed", result };
        await hooks["execute.after"]?.(event);
        return {
          original: result,
          result: event.status === "completed" ? event.result : undefined,
        };
      };
    },

    async call(write: () => Promise<unknown>, options: Options = {}) {
      const settle = await world.open(options);
      await write();
      return settle();
    },

    read(path: string, content: string, options: Options = {}) {
      return world.call(async () => {}, {
        tool: "read",
        input: { path },
        result: { content: "Read file", output: { type: "text", offset: 1, content } },
        ...options,
      });
    },

    background(
      shellID: string,
      options: Options = {},
      early: () => Promise<unknown> = async () => {},
    ) {
      return world.call(early, {
        tool: "shell",
        result: { content: "moved to the background", metadata: { status: "running", shellID } },
        ...options,
      });
    },

    prompt(messageID: string, sessionID = "ses_test") {
      return sessionHooks.prompt?.({ sessionID, messageID });
    },

    idle(sessionID = "ses_test", running: (string | Job)[] = []) {
      return sessionHooks["experimental.idle"]?.({
        sessionID,
        background: running.map((job) =>
          typeof job === "string" ? { kind: "shell", sessionID, shellID: job } : job,
        ),
      });
    },

    context(sessionID = "ses_test") {
      return world.entries.get(sessionID)?.get("impeccable.design");
    },

    published() {
      return world.admissions.map((admission) => admission.text).join("\n");
    },

    editView: () => writeFile(world.file, editedPage),

    async useLauncher(hookScript: string, contextScript = undocumented) {
      const directory = join(world.root, ".opencode/skills/impeccable");
      await rm(directory);
      await mkdir(join(directory, "scripts"), { recursive: true });
      await writeFile(
        join(directory, "scripts/impeccable"),
        [
          "#!/bin/sh",
          `if [ "$1" = engine-probe ]; then echo 'impeccable-engine ${world.engineVersion}'; exit; fi`,
          `if [ "$1" = context ]; then`,
          `echo context >> '${join(world.root, "context.log")}'`,
          contextScript,
          "exit",
          "fi",
          "input=$(cat)",
          `printf '%s\\n' "$input" >> '${join(world.root, "hook.log")}'`,
          hookScript,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
    },

    writeEngineCache(files: string[], sessionID = "ses_test") {
      return put(
        join(world.app, ".impeccable/hook.cache.json"),
        JSON.stringify({
          sessions: { [sessionID]: { files: Object.fromEntries(files.map((file) => [file, {}])) } },
        }),
      );
    },

    async received(): Promise<
      { session_id: string; tool_input?: { file_path: string }; [key: string]: unknown }[]
    > {
      const log = await readFile(join(world.root, "hook.log"), "utf8").catch(() => "");
      return log
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },

    async contextRuns() {
      const log = await readFile(join(world.root, "context.log"), "utf8").catch(() => "");
      return log.split("\n").filter(Boolean).length;
    },

    async launched(count: number) {
      await vi.waitFor(async () => expect(await world.received()).toHaveLength(count), {
        timeout: 3_000,
      });
    },
  };

  beforeEach(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "impeccable-plugin-")));
    const app = join(root, "apps/web");
    Object.assign(world, {
      root,
      app,
      file: join(app, "src/view.html"),
      options: {},
      location: ".",
      engineVersion: "0.1.36",
      admissions: [],
      admissionFailures: 0,
      stored: new Map(),
      storageBroken: false,
      entries: new Map(),
      entriesBroken: false,
      order: [],
    });
    const home = join(root, "home");
    await mkdir(join(home, ".impeccable"), { recursive: true });
    await symlink(binaries, join(home, ".impeccable/bin"), "dir");
    vi.stubEnv("HOME", home);
    vi.stubEnv("IMPECCABLE_HOME", join(home, ".impeccable"));
    await mkdir(join(app, "src"), { recursive: true });
    await mkdir(join(app, ".impeccable"));
    await mkdir(join(root, ".opencode/skills"), { recursive: true });
    await symlink(officialSkill, join(root, ".opencode/skills/impeccable"), "dir");
    await writeFile(join(root, "package.json"), '{"workspaces":["apps/*"]}');
    await writeFile(join(app, "package.json"), "{}");
    await writeFile(join(app, "PRODUCT.md"), `${productDoc}\n`);
    await writeFile(join(app, "DESIGN.md"), `${designDoc}\n`);
    await writeFile(join(app, ".impeccable/config.json"), '{"hook":{"quiet":true}}');
    await writeFile(world.file, badPage);
    await world.load();
  });

  afterEach(async () => {
    await dispose();
    vi.unstubAllEnvs();
    await rm(world.root, { recursive: true, force: true });
  });

  return world;
}
