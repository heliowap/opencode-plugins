import { record } from "./record.ts";

export type Storage = {
  get(key: string): Promise<unknown>;
  set(key: string, value: { id: string; continued: boolean }): Promise<unknown>;
  remove(key: string): Promise<unknown>;
};

type Prompt = { id: string; continued: boolean };

const key = (sessionID: string) => `prompt:${sessionID}`;

function parse(value: unknown): Prompt {
  return record(value) && typeof value.id === "string"
    ? { id: value.id, continued: value.continued === true }
    : { id: "", continued: false };
}

export class PromptBudget {
  private readonly prompts = new Map<string, Prompt>();

  constructor(private readonly storage: Storage) {}

  async current(sessionID: string) {
    const known = this.prompts.get(sessionID);
    if (known) return known;
    const stored = parse(await this.storage.get(key(sessionID)));
    const prompt = this.prompts.get(sessionID) ?? stored;
    this.prompts.set(sessionID, prompt);
    return prompt;
  }

  async admit(sessionID: string, messageID: string) {
    if ((await this.current(sessionID)).id !== messageID)
      this.prompts.set(sessionID, { id: messageID, continued: false });
    await this.save(sessionID);
  }

  async spend(sessionID: string, promptID: string) {
    const prompt = this.prompts.get(sessionID);
    if (prompt?.id !== promptID) return;
    prompt.continued = true;
    await this.save(sessionID);
  }

  async forget(sessionID: string) {
    this.prompts.delete(sessionID);
    await this.storage.remove(key(sessionID));
  }

  private async save(sessionID: string) {
    const prompt = this.prompts.get(sessionID);
    if (prompt) await this.storage.set(key(sessionID), { ...prompt });
  }
}
