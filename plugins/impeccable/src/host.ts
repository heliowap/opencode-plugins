// The parts of the OpenCode 2.4.5 plugin context this plugin uses. `index.ts` checks that the
// default export still satisfies the published `Plugin` type.
import type { ToolHooks } from "@opencode/plugin/promise/tool";
import type { Entries } from "./design-context.ts";
import type { Storage } from "./prompt-budget.ts";

type After = ToolHooks["execute.after"];
export type Call = { tool: string; id: string; sessionID: string };

export type Events = {
  "execute.before": Call;
  "execute.after": Call &
    Pick<After, "input"> &
    (
      | Pick<Extract<After, { status: "completed" }>, "codemode" | "status" | "result">
      | Pick<Extract<After, { status: "error" }>, "codemode" | "status">
    );
};

export type Completed = Extract<Events["execute.after"], { status: "completed" }>;

export type SessionEvents = {
  prompt: { sessionID: string; messageID: string };
  "experimental.idle": {
    sessionID: string;
    background: ReadonlyArray<{
      readonly kind: string;
      readonly sessionID?: string;
      readonly shellID?: string;
    }>;
  };
};

export type Synthetic = {
  sessionID: string;
  id: string;
  text: string;
  description: string;
  resume: boolean;
};

export type Host = {
  options?: Readonly<Record<string, unknown>>;
  location: { directory: string; project: { directory: string } };
  storage: Storage;
  tool: {
    hook<Name extends keyof Events>(
      name: Name,
      callback: (event: Events[Name]) => Promise<void>,
    ): Promise<unknown>;
  };
  session: {
    hook<Name extends keyof SessionEvents>(
      name: Name,
      callback: (event: SessionEvents[Name]) => Promise<void>,
    ): Promise<unknown>;
    instructions: { entry: Entries };
    synthetic(input: Synthetic): Promise<unknown>;
  };
  event: {
    subscribe(options: {
      signal: AbortSignal;
      types: "session.deleted"[];
    }): AsyncIterable<{ data: { sessionID: string } }>;
  };
};
