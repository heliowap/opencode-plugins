import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { contextPaths, quotedDocuments } from "./context-output.ts";
import type { Engine } from "./engine.ts";
import { documents, upward } from "./resolution.ts";

export type Entries = {
  list(input: { sessionID: string }): Promise<ReadonlyArray<{ readonly key: string }>>;
  put(input: { sessionID: string; key: string; value: string }): Promise<unknown>;
  remove(input: { sessionID: string; key: string }): Promise<unknown>;
};

const key = "impeccable.design";

export async function clearDesignContext(entries: Entries, sessionID: string) {
  if ((await entries.list({ sessionID })).some((entry) => entry.key === key))
    await entries.remove({ sessionID, key });
}

const inputs = documents.flatMap((name) => [
  name,
  name[0] + name.slice(1).toLowerCase(),
  name.toLowerCase(),
]);
const configInputs = [
  ".impeccable/design.json",
  ".impeccable/config.json",
  ".impeccable/config.local.json",
];
const surfaces = ".impeccable/surfaces";

async function readRegular(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) return null;
      return await file.readFile("utf8");
    } finally {
      await file.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

export class DesignContext {
  private readonly current = new Map<string, string>();
  private readonly resolvedInputs = new Set<string>();

  constructor(
    private readonly target: string,
    private readonly label: string,
    private readonly engine: Engine,
    private readonly entries: Entries,
    private readonly projectRoot: string,
  ) {}

  async inputsHash() {
    const hash = createHash("sha256");
    const candidates = [
      ...upward(this.target, this.projectRoot).flatMap((directory) =>
        ["", ".agents/context", "docs"].flatMap((folder) =>
          inputs.map((name) => join(directory, folder, name)),
        ),
      ),
      ...configInputs.map((name) => join(this.target, name)),
      // Which briefs exist decides whether the engine quotes one, so the listing is an input too.
      ...(await readdir(join(this.target, surfaces)).catch(() => []))
        .filter((name) => name.endsWith(".md"))
        .sort()
        .map((name) => join(this.target, surfaces, name)),
    ];
    const paths = new Set([...candidates, ...this.resolvedInputs]);
    const contents = [...paths].map(async (path) =>
      JSON.stringify([path, await readRegular(path)]),
    );
    for (const content of await Promise.all(contents)) hash.update(`${content.length}:${content}`);
    return hash.digest("hex");
  }

  async attach(sessionID: string, deadline: AbortSignal) {
    try {
      const hash = await this.inputsHash();
      if (this.current.get(sessionID) === hash) return true;
      const output = await this.engine.context(deadline);
      const paths = Object.values(contextPaths(output)).filter((path) => path !== null);
      const sources = new Map(
        await Promise.all(paths.map(async (path) => {
          const text = await readRegular(resolve(this.target, path));
          if (text === null) throw new Error("Impeccable context input is unreadable");
          return [path, text] as const;
        })),
      );
      for (const path of paths) this.resolvedInputs.add(resolve(this.target, path));
      const quoted = quotedDocuments(output, sources);
      deadline.throwIfAborted();
      if (quoted) await this.entries.put({ sessionID, key, value: `${this.label}\n\n${quoted}` });
      else await clearDesignContext(this.entries, sessionID);
      this.current.set(sessionID, hash);
      return true;
    } catch {
      return false;
    }
  }

  async refreshIfAttached(sessionID: string, deadline: AbortSignal) {
    if (await this.has(sessionID)) await this.attach(sessionID, deadline);
  }

  forget(sessionID: string) {
    this.current.delete(sessionID);
  }

  private async has(sessionID: string) {
    // Fails open: on a prompt, a failed lookup only skips the refresh (the hook's guard catches it).
    return (await this.entries.list({ sessionID })).some((entry) => entry.key === key);
  }
}
