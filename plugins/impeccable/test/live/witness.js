// It sorts after "impeccable", so its hooks run after the plugin under test.
import { appendFileSync } from "node:fs";

const log = (entry) =>
  appendFileSync(process.env.WITNESS_LOG, `${JSON.stringify({ t: Date.now(), ...entry })}\n`);

export default {
  id: "acceptance.witness",
  async setup(context) {
    const controller = new AbortController();
    log({ at: "setup", version: context.app.version });
    await context.tool.hook("execute.before", (event) => {
      log({ at: "tool.before", tool: event.tool });
    });
    await context.tool.hook("execute.after", (event) => {
      log({ at: "tool.after", tool: event.tool, status: event.status });
    });
    await context.session.hook("experimental.idle", (event) => {
      log({ at: "idle", background: event.background.map((job) => job.kind ?? job) });
    });
    const watching = (async () => {
      for await (const event of context.event.subscribe({
        signal: controller.signal,
        types: ["session.step.ended", "session.execution.succeeded", "session.execution.failed"],
      })) {
        log({ at: event.type });
      }
    })().catch(() => {});
    return async () => {
      controller.abort();
      await watching;
    };
  },
};
