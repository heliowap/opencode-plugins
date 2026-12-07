// Reads the engine's own record of the files a session touched. The record is private to the engine
// and only informs two notices: the final pass's file cap, and a failed final pass. A layout is read
// only for the versions it was verified on.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { record } from "./record.ts";

// 0.1.36 records a session's files in the project cache. 0.1.38 also keeps them outside it.
const layouts: Record<string, { perSession: boolean }> = {
  "0.1.36": { perSession: false },
  "0.1.38": { perSession: true },
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

async function json(path: string): Promise<unknown> {
  return readFile(path, "utf8")
    .then((text): unknown => JSON.parse(text))
    .catch(() => undefined);
}

async function cachedFiles(directory: string, sessionID: string) {
  const cache = await json(join(directory, ".impeccable/hook.cache.json"));
  if (!record(cache) || !record(cache.sessions)) return [];
  const session = cache.sessions[sessionID];
  return record(session) && record(session.files) ? Object.keys(session.files) : [];
}

async function sessionFiles(store: string, directory: string, sessionID: string) {
  const state = await json(join(store, sha256(sessionID), sha256(`root-state:${directory}`)));
  if (!record(state) || state.version !== 1 || !Array.isArray(state.editedFiles)) return [];
  return state.editedFiles.filter((file): file is string => typeof file === "string");
}

export class EngineState {
  /** `directories` are the target and those above it, up to the project root. */
  constructor(
    private readonly directories: string[],
    private readonly version: () => Promise<string | undefined>,
    private readonly env: Record<string, string | undefined>,
  ) {}

  /** The recorded files, in the order the final pass reads them. */
  async touched(sessionID: string) {
    const layout = layouts[(await this.version()) ?? ""];
    if (!layout) return [];
    const store =
      this.env.IMPECCABLE_HOOK_SESSION_DIR ||
      join(this.env.HOME || homedir(), ".impeccable/hook-sessions");
    const files = new Set<string>();
    for (const directory of this.directories) {
      for (const file of await cachedFiles(directory, sessionID)) files.add(file);
      if (layout.perSession)
        for (const file of await sessionFiles(store, directory, sessionID)) files.add(file);
    }
    return [...files];
  }

  /** The recorded files that still exist, which is what the final pass counts. */
  async present(sessionID: string) {
    return (await this.touched(sessionID)).filter((path) => existsSync(path));
  }
}
