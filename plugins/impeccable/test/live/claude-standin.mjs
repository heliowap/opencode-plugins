import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const LIMIT = 10;
const log = process.env.CLAUDE_STANDIN_LOG;
const script = JSON.parse(process.env.CLAUDE_STANDIN_SCRIPT);
const argv = process.argv.slice(2);

const strings = (value) =>
  typeof value === "string" ? [value] : Object.values(value ?? {}).flatMap(strings);
const record = (entry) => appendFileSync(log, `${JSON.stringify(entry)}\n`);
const received = (role, value) => record({ role, text: strings(value).join("\n") });
const answered = () =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter((line) => "reply" in JSON.parse(line)).length;

received("system", argv);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const session_id = flag("--session-id") ?? flag("--resume") ?? randomUUID();
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const event = (type, rest) => send({ type, session_id, uuid: randomUUID(), ...rest });
const usage = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
};

let hooks = {};
let id = 0;
const waiting = new Map();
const request = (body) =>
  new Promise((resolve) => {
    const request_id = `standin_${++id}`;
    waiting.set(request_id, resolve);
    send({ type: "control_request", request_id, request: body });
  });
const assistant = (content) =>
  event("assistant", {
    parent_tool_use_id: null,
    message: { id: `msg_${randomUUID()}`, role: "assistant", model: "sonnet", content, usage },
  });
const stream = (value) => event("stream_event", { parent_tool_use_id: null, event: value });

const mcp = (message) => request({ subtype: "mcp_message", server_name: "opencode", message });

async function useTool(name, input) {
  const tool_use_id = `toolu_${randomUUID().replaceAll("-", "")}`;
  const tool_name = `mcp__opencode__${name}`;
  stream({ type: "message_start", message: { id: `msg_${tool_use_id}`, model: "sonnet", usage } });
  assistant([{ type: "tool_use", id: tool_use_id, name: tool_name, input }]);
  stream({ type: "message_stop" });
  for (const callback_id of hooks.PreToolUse?.[0]?.hookCallbackIds ?? [])
    await request({
      subtype: "hook_callback",
      callback_id,
      tool_use_id,
      input: {
        hook_event_name: "PreToolUse",
        tool_name,
        tool_use_id,
        tool_input: input,
        session_id,
        cwd: process.cwd(),
      },
    });
  await mcp({
    jsonrpc: "2.0",
    id: ++id,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "standin", version: "1" },
    },
  });
  const reply = await mcp({
    jsonrpc: "2.0",
    id: ++id,
    method: "tools/call",
    params: { name, arguments: input },
  });
  const content = reply.mcp_response?.result?.content;
  received("tool", content);
  event("user", {
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id, content }] },
  });
}

async function turn() {
  for (;;) {
    const n = answered();
    const step = n < LIMIT ? (script[n] ?? { text: "Done." }) : { text: "runaway" };
    record({ reply: step.tool ?? "text" });
    if (step.tool) {
      await useTool(step.tool, step.input);
      continue;
    }
    assistant([{ type: "text", text: step.text }]);
    event("result", {
      subtype: "success",
      is_error: false,
      num_turns: 1,
      stop_reason: "end_turn",
      result: step.text,
      usage,
    });
    return;
  }
}

const responses = {
  initialize: {
    commands: [],
    agents: [],
    output_style: "default",
    available_output_styles: ["default"],
    models: [
      {
        value: "sonnet",
        displayName: "Sonnet",
        description: "stand-in",
        supportedEffortLevels: ["high"],
      },
    ],
    account: { tokenSource: "claude.ai", apiProvider: "firstParty" },
    claude_code_version: "2.1.300",
  },
  get_context_usage: {
    rawMaxTokens: 200000,
    maxTokens: 200000,
    totalTokens: 1,
    percentage: 0,
    categories: [],
  },
};

let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_response") {
    waiting.get(message.response.request_id)?.(message.response.response);
    waiting.delete(message.response.request_id);
    return;
  }
  if (message.type === "control_request") {
    const { subtype } = message.request;
    if (subtype === "initialize") hooks = message.request.hooks ?? {};
    received("system", message.request);
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: responses[subtype] ?? {},
      },
    });
    return;
  }
  if (message.type !== "user") return;
  received("user", message.message.content);
  queue = queue.then(() => {
    event("system", {
      subtype: "init",
      model: "sonnet",
      cwd: process.cwd(),
      tools: [],
      mcp_servers: [{ name: "opencode", status: "connected" }],
      claude_code_version: "2.1.300",
    });
    return turn();
  });
});
