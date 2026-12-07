import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { quotedDocuments } from "./context-output.ts";
import type { Engine } from "./engine.ts";
import { documents } from "./resolution.ts";

export type Entries = {
  list(input: { sessionID: string }): Promise<ReadonlyArray<{ readonly key: string }>>;
  put(input: { sessionID: string; key: string; value: string }): Promise<unknown>;
  remove(input: { sessionID: string; key: string }): Promise<unknown>;
};

const key = "impeccable.design";
const inputs = [
  ...documents,
  ".impeccable/design.json",
  ".impeccable/config.json",
  ".impeccable/config.local.json",
];

export class DesignContext {
  private readonly current = new Map<string, string>();

  constructor(
    private readonly target: string,
    private readonly label: string,
    private readonly engine: Engine,
    private readonly entries: Entries,
  ) {}

  async inputsHash() {
    const hash = createHash("sha256");
    const contents = inputs.map((name) =>
      readFile(join(this.target, name), "utf8").catch(() => ""),
    );
    for (const content of await Promise.all(contents)) hash.update(`${content.length}:${content}`);
    return hash.digest("hex");
  }

  async attach(sessionID: string, deadline: AbortSignal) {
    try {
      const hash = await this.inputsHash();
      if (this.current.get(sessionID) === hash) return true;
      const quoted = quotedDocuments(await this.engine.context(deadline));
      deadline.throwIfAborted();
      if (quoted) await this.entries.put({ sessionID, key, value: `${this.label}\n\n${quoted}` });
      else if (await this.has(sessionID)) await this.entries.remove({ sessionID, key });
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
