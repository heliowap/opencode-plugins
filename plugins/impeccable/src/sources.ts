import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, normalize } from "node:path";
import { cameFrom, isSkipped, isSource, type Snapshot } from "./policy.ts";

export type SnapshotResult = { available: true; files: Snapshot } | { available: false };

function removed(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export class Sources {
  /** `skill` is the official skill's canonical directory, which may sit inside the target. */
  constructor(
    private readonly target: string,
    private readonly skill: string,
  ) {}

  async snapshot(): Promise<SnapshotResult> {
    const files = new Map<string, string>();
    const walk = async (directory: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const path = join(directory, entry.name);
        try {
          if (entry.isDirectory()) {
            if (!isSkipped(entry.name, basename(directory)) && path !== this.skill)
              await walk(path);
          } else if (entry.isFile() && isSource(entry.name))
            files.set(path, await readFile(path, "utf8"));
        } catch (error) {
          if (!removed(error)) throw error;
        }
      }
    };
    try {
      await walk(this.target);
    } catch {
      return { available: false };
    }
    return { available: true, files };
  }

  /** Whether a `read` of `writtenPath` that returned `text` was a read of a UI source. */
  async wasRead(writtenPath: string, text: string) {
    if (!text || !isSource(writtenPath)) return false;
    const result = await this.snapshot();
    if (!result.available) return false;
    const named = normalize(writtenPath);
    const exact = isAbsolute(named) ? await realpath(named).catch(() => named) : undefined;
    return cameFrom(result.files, named, exact, text);
  }
}
