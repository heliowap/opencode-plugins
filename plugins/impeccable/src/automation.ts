import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { DesignContext } from "./design-context.ts";
import type { Engine } from "./engine.ts";
import type { EngineState } from "./engine-state.ts";
import type { Events, Host, SessionEvents, Synthetic } from "./host.ts";
import { header, type Messages } from "./messages.ts";
import {
  backgroundShellID,
  budgetMilliseconds,
  callKey,
  changes,
  leftOut,
  takesFinalPass,
  withReports,
  writers,
} from "./policy.ts";
import type { PromptBudget } from "./prompt-budget.ts";
import { record } from "./record.ts";
import type { SnapshotResult, Sources } from "./sources.ts";

type TargetState = { sources: SnapshotResult; documents: string };
type Session = {
  closed: AbortController;
  signal: AbortSignal;
  backgroundShells: Map<string, TargetState>;
  checkedContent: Map<string, string>;
  unreviewed: Set<string>;
  pendingContext?: { warned: boolean };
};
type ToolWindow = { session: Session; before: TargetState };

type Parts = {
  target: string;
  engine: Engine;
  engineState: EngineState;
  sources: Sources;
  design: DesignContext;
  budget: PromptBudget;
  messages: Messages;
  synthetic: Host["session"]["synthetic"];
};

export class Automation {
  private readonly sessions = new Map<string, Session>();
  private readonly windows = new Map<string, ToolWindow>();
  private readonly disposed = new AbortController();

  constructor(private readonly parts: Parts) {}

  get signal() {
    return this.disposed.signal;
  }

  async prompt({ sessionID, messageID }: SessionEvents["prompt"]) {
    const session = this.track(sessionID);
    if (session.signal.aborted) return;
    await this.parts.budget.admit(sessionID, messageID);
    await this.parts.design.refreshIfAttached(sessionID, this.budgeted(session));
  }

  async before(event: Events["execute.before"]) {
    if (!writers.has(event.tool)) return;
    const session = this.track(event.sessionID);
    this.windows.set(callKey(event), { session, before: await this.look() });
  }

  async after(event: Events["execute.after"]) {
    if (event.tool === "read") await this.afterRead(event);
    else if (writers.has(event.tool)) await this.afterWrite(event);
  }

  /** Whatever it publishes continues the same execution. */
  async idle(event: SessionEvents["experimental.idle"]) {
    const { sessionID, background } = event;
    const session = this.track(sessionID);
    const running = new Set(background.map((job) => job.shellID));
    const reports: string[] = [];
    for (const [shellID, before] of session.backgroundShells) {
      if (running.has(shellID)) continue;
      session.backgroundShells.delete(shellID);
      reports.push(...(await this.inspect(sessionID, session, before, session.checkedContent)));
    }
    try {
      const prompt = await this.parts.budget.current(sessionID);
      if (takesFinalPass(event, prompt)) {
        const final = await this.finalPass(sessionID, session);
        if (final.length && !session.signal.aborted) {
          reports.push(...final);
          await this.parts.budget.spend(sessionID, prompt.id);
        }
      }
    } catch {
      console.warn("[impeccable] Could not record the final pass.");
    }
    const notices =
      reports.length || session.pendingContext
        ? await this.attachContext(sessionID, session, this.budgeted(session))
        : [];
    const messages = [...reports, ...notices];
    if (messages.length && !session.signal.aborted)
      await this.publish(sessionID, session, messages);
  }

  async deleted(sessionID: string) {
    const session = this.sessions.get(sessionID);
    session?.closed.abort();
    this.sessions.delete(sessionID);
    for (const [id, window] of this.windows)
      if (window.session === session) this.windows.delete(id);
    this.parts.design.forget(sessionID);
    await this.parts.budget
      .forget(sessionID)
      .catch(() => console.warn("[impeccable] Could not clean up the deleted session."));
  }

  async dispose() {
    this.disposed.abort();
    this.windows.clear();
    this.sessions.clear();
    await this.parts.engine.close();
  }

  private track(sessionID: string) {
    const known = this.sessions.get(sessionID);
    if (known) return known;
    const closed = new AbortController();
    const session: Session = {
      closed,
      signal: AbortSignal.any([this.disposed.signal, closed.signal]),
      backgroundShells: new Map(),
      checkedContent: new Map(),
      unreviewed: new Set(),
    };
    this.sessions.set(sessionID, session);
    return session;
  }

  private async look(): Promise<TargetState> {
    const [sources, documents] = await Promise.all([
      this.parts.sources.snapshot(),
      this.parts.design.inputsHash(),
    ]);
    return { sources, documents };
  }

  private budgeted(session: Session) {
    return AbortSignal.any([AbortSignal.timeout(budgetMilliseconds), session.signal]);
  }

  private async inspect(
    sessionID: string,
    session: Session,
    before: TargetState,
    seen?: ReadonlyMap<string, string>,
  ) {
    const { engine, messages, target } = this.parts;
    const deadline = this.budgeted(session);
    const after = await this.look();
    if (!before.sources.available || !after.sources.available) return [messages.unreadable];
    const changed = changes(before.sources.files, after.sources.files);
    const reports: string[] = [];
    const missed: string[] = [];
    for (const change of changed) {
      if (seen?.get(change.path) === change.content) continue;
      try {
        const report = await engine.check(sessionID, change, deadline);
        session.checkedContent.set(change.path, change.content);
        session.unreviewed.add(change.path);
        if (report) reports.push(report);
      } catch {
        missed.push(relative(target, change.path));
      }
    }
    if (missed.length) reports.push(messages.unchecked(missed));
    if (changed.length || after.documents !== before.documents)
      reports.push(...(await this.attachContext(sessionID, session, deadline)));
    return reports;
  }

  private async attachContext(sessionID: string, session: Session, deadline: AbortSignal) {
    const pending = (session.pendingContext ??= { warned: false });
    if (deadline.aborted) return [];
    if (await this.parts.design.attach(sessionID, deadline)) {
      session.pendingContext = undefined;
      return [];
    }
    if (pending.warned) return [];
    pending.warned = true;
    return [this.parts.messages.noContext];
  }

  private async finalPass(sessionID: string, session: Session) {
    const { engine, engineState, messages, target } = this.parts;
    try {
      const report = await engine.stop(sessionID, this.budgeted(session));
      const missed = leftOut(await engineState.present(sessionID), session.unreviewed);
      session.unreviewed.clear();
      const reports = report ? [report] : [];
      if (missed.length)
        reports.push(messages.capped(missed.map((path) => relative(target, path))));
      return reports;
    } catch {
      const touchedTarget =
        session.checkedContent.size > 0 || (await engineState.touched(sessionID)).length > 0;
      return touchedTarget ? [messages.unfinished] : [];
    }
  }

  private async publish(sessionID: string, session: Session, reports: string[]) {
    const message: Synthetic = {
      sessionID,
      id: `msg_impeccable_${randomUUID()}`,
      text: [header, ...reports].join("\n\n"),
      description: "Impeccable",
      resume: false,
    };
    await this.parts
      .synthetic(message)
      .catch(() => (session.signal.aborted ? undefined : this.parts.synthetic(message)))
      .catch(() => console.warn("[impeccable] Could not deliver the report to the session."));
  }

  private async deliver(event: Events["execute.after"], session: Session, reports: string[]) {
    if (!reports.length || session.signal.aborted) return;
    if (event.status === "completed" && !event.codemode) {
      event.result = withReports(event.result, reports);
      return;
    }
    // A Code Mode script can drop a nested result and a failed call has none, so store a message.
    await this.publish(event.sessionID, session, reports);
  }

  private async afterRead(event: Events["execute.after"]) {
    if (event.status !== "completed") return;
    const { input } = event;
    const output: unknown = event.result.output;
    if (!record(input) || typeof input.path !== "string") return;
    if (!record(output) || typeof output.content !== "string") return;
    if (!(await this.parts.sources.wasRead(input.path, output.content))) return;
    const session = this.track(event.sessionID);
    await this.deliver(
      event,
      session,
      await this.attachContext(event.sessionID, session, this.budgeted(session)),
    );
  }

  private async afterWrite(event: Events["execute.after"]) {
    const window = this.windows.get(callKey(event));
    if (!window) return;
    this.windows.delete(callKey(event));
    const { session, before } = window;
    const shellID = backgroundShellID(event);
    if (shellID && before.sources.available) session.backgroundShells.set(shellID, before);
    await this.deliver(event, session, await this.inspect(event.sessionID, session, before));
  }
}
