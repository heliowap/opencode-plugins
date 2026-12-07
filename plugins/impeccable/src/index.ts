import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { Automation } from "./automation.ts";
import { clearDesignContext, DesignContext } from "./design-context.ts";
import { resolve } from "./discovery.ts";
import { EngineState } from "./engine-state.ts";
import { Engine } from "./engine.ts";
import type { Events, Host, SessionEvents } from "./host.ts";
import { messagesFor } from "./messages.ts";
import { PromptBudget } from "./prompt-budget.ts";
import { inactive, noDocuments, upward } from "./resolution.ts";
import { Sources } from "./sources.ts";

export type { Events, Host, SessionEvents };

// A hook that throws fails the tool, the prompt or the whole execution.
function guarded<Event>(run: (event: Event) => Promise<void>) {
  return async (event: Event) => {
    try {
      await run(event);
    } catch {
      console.warn("[impeccable] Automation failed. The session's work was preserved.");
    }
  };
}

export default {
  id: "allcont.impeccable",
  async setup(context: Host) {
    // This loads in every Location of a global install, so a project it cannot serve is not an error.
    const resolution = await resolve({
      projectDirectory: context.location.project.directory,
      locationDirectory: context.location.directory,
      options: context.options,
      env: process.env,
      platform: process.platform,
    }).catch(() => inactive("this project could not be inspected"));
    if (resolution.status !== "ready") {
      // Only stderr leaves a standalone server, with --print-logs. Stdout never does.
      if (!resolution.quiet)
        console.warn(`[impeccable] Inactive in this project: ${resolution.reason}`);
      if (resolution.reason === noDocuments)
        await context.session.hook(
          "prompt",
          guarded(async ({ sessionID }: SessionEvents["prompt"]) => {
            await clearDesignContext(context.session.instructions.entry, sessionID);
          }),
        );
      return;
    }
    const { projectRoot, targetDirectory: target, skillDirectory, launcher } = resolution;
    const messages = messagesFor(relative(projectRoot, target));
    const engine = new Engine(launcher, target);
    const automation = new Automation({
      target,
      engine,
      engineState: new EngineState(
        upward(target, projectRoot),
        () => engine.version(),
        process.env,
      ),
      sources: new Sources(target, await realpath(skillDirectory)),
      design: new DesignContext(
        target,
        messages.contextLabel,
        engine,
        context.session.instructions.entry,
        projectRoot,
      ),
      budget: new PromptBudget(context.storage),
      messages,
      synthetic: (input) => context.session.synthetic(input),
    });

    const watching = (async () => {
      try {
        for await (const { data } of context.event.subscribe({
          signal: automation.signal,
          types: ["session.deleted"],
        }))
          await automation.deleted(data.sessionID);
      } catch {
        if (!automation.signal.aborted)
          console.warn("[impeccable] Could not watch for deleted sessions.");
      }
    })();

    await context.session.hook(
      "prompt",
      guarded((event: SessionEvents["prompt"]) => automation.prompt(event)),
    );
    await context.tool.hook(
      "execute.before",
      guarded((event: Events["execute.before"]) => automation.before(event)),
    );
    await context.tool.hook(
      "execute.after",
      guarded((event: Events["execute.after"]) => automation.after(event)),
    );
    await context.session.hook(
      "experimental.idle",
      guarded((event: SessionEvents["experimental.idle"]) => automation.idle(event)),
    );

    return async () => {
      await Promise.all([automation.dispose(), watching]);
    };
  },
} satisfies Plugin.Plugin;
