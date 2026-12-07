import { spawn } from "node:child_process";
import { budgetMilliseconds, type Change } from "./policy.ts";
import { record } from "./record.ts";

const hookEnvironment = { IMPECCABLE_HOOK_QUIET: "1", IMPECCABLE_HOOK_HARNESS: "claude" };
// Without the first one, `context` also repairs hook manifests in the project.
const contextEnvironment = {
  IMPECCABLE_HOOK_DISABLED: "1",
  IMPECCABLE_NO_UPDATE_CHECK: "1",
  IMPECCABLE_NO_TELEMETRY: "1",
  IMPECCABLE_NO_STALENESS_CHECK: "1",
  IMPECCABLE_NO_TASTE: "1",
};

/**
 * The official engine rewrites one cache file per target, and parallel runs lose each other's
 * entries, so this runs one process at a time.
 */
export class Engine {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly closed = new AbortController();
  private probed?: Promise<string | undefined>;

  constructor(
    private readonly launcher: string,
    private readonly target: string,
  ) {}

  async check(sessionID: string, change: Change, deadline: AbortSignal) {
    return report(
      await this.hook(deadline, {
        session_id: sessionID,
        hook_event_name: "PostToolUse",
        // The Write response shape carries the pre-image the engine needs to attribute a finding.
        tool_name: "Write",
        tool_input: { file_path: change.path },
        tool_response: {
          filePath: change.path,
          type: change.original === null ? "create" : "update",
          originalFile: change.original,
          content: change.content,
        },
      }),
    );
  }

  async stop(sessionID: string, deadline: AbortSignal) {
    return report(
      await this.hook(deadline, {
        session_id: sessionID,
        hook_event_name: "Stop",
        stop_hook_active: false,
      }),
    );
  }

  async context(deadline: AbortSignal) {
    const output = await this.run(deadline, "context", contextEnvironment);
    // At a monorepo root the engine asks which workspace to use. An explicit target answers that,
    // but it also makes the engine skip a lone saved surface brief, so it is passed only then.
    if (!output.startsWith("TARGET_SELECTION_REQUIRED:")) return output;
    return this.run(deadline, "context", contextEnvironment, "", ["--target", "."]);
  }

  /**
   * The version the launcher really runs, which `IMPECCABLE_BIN` can make differ from the skill's.
   * It writes nothing, so it does not wait in the queue.
   */
  version() {
    return (this.probed ??= this.probe().catch(() => {
      this.probed = undefined;
      return undefined;
    }));
  }

  private async probe() {
    const output = await launch(this.launcher, "engine-probe", {
      cwd: this.target,
      environment: contextEnvironment,
      input: "",
      signal: AbortSignal.any([AbortSignal.timeout(budgetMilliseconds), this.closed.signal]),
    });
    return /^impeccable-engine (\S+)/.exec(output)?.[1];
  }

  async close() {
    this.closed.abort();
    await this.queue;
  }

  private hook(deadline: AbortSignal, event: Record<string, unknown>) {
    const input = JSON.stringify({ cwd: this.target, ...event });
    return this.run(deadline, "hook", hookEnvironment, input);
  }

  private run(
    deadline: AbortSignal,
    verb: string,
    environment: Record<string, string>,
    input = "",
    args: string[] = [],
  ) {
    const signal = AbortSignal.any([deadline, this.closed.signal]);
    const run = this.queue.then(() =>
      launch(this.launcher, verb, { cwd: this.target, environment, input, signal }, args),
    );
    this.queue = run.catch(() => {});
    return Promise.race([run, aborted(signal)]);
  }
}

function aborted(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function report(stdout: string) {
  if (!stdout.trim()) return undefined;
  const response: unknown = JSON.parse(stdout);
  if (!record(response) || !record(response.hookSpecificOutput))
    throw new Error("Invalid Impeccable hook response");
  const context = response.hookSpecificOutput.additionalContext;
  if (typeof context !== "string") throw new Error("Invalid Impeccable hook context");
  return context.trim() ? context : undefined;
}

type Launch = {
  cwd: string;
  environment: Record<string, string>;
  input: string;
  signal: AbortSignal;
};

function launch(
  launcher: string,
  verb: string,
  { cwd, environment, input, signal }: Launch,
  args: string[] = [],
) {
  signal.throwIfAborted();
  const child = spawn(launcher, [verb, ...args], {
    cwd,
    env: { ...process.env, ...environment },
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let bytes = 0;
    const chunks: Buffer[] = [];
    const cancel = () => fail(new Error("Impeccable was cancelled or timed out"));
    signal.addEventListener("abort", cancel, { once: true });

    function settle() {
      settled = true;
      signal.removeEventListener("abort", cancel);
    }

    function fail(error: Error) {
      if (settled) return;
      settle();
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.unref();
      reject(error);
    }

    child.once("error", fail);
    child.stdin.once("error", fail);
    child.stdout.once("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > 64 * 1024) {
        fail(new Error("Impeccable output exceeded its limit"));
        return;
      }
      chunks.push(chunk);
    });
    child.once("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        fail(new Error("Impeccable failed"));
        return;
      }
      settle();
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    // Writing even an empty string fails with EPIPE once a command that reads nothing has exited.
    child.stdin.end(input || undefined);
  });
}
