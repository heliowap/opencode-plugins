import { createServer } from "node:http";

const LIMIT = 10;

const flatten = (content) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");

function answer(response, step, n) {
  const delta = step.tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: `call_${n}`,
            type: "function",
            function: { name: step.tool, arguments: JSON.stringify(step.input) },
          },
        ],
      }
    : { content: step.text };
  const chunk = (choice, extra) =>
    `data: ${JSON.stringify({
      id: `chat_${n}`,
      object: "chat.completion.chunk",
      created: 0,
      model: "scripted",
      choices: [choice],
      ...extra,
    })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(chunk({ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }));
  response.write(
    chunk(
      { index: 0, delta: {}, finish_reason: step.tool ? "tool_calls" : "stop" },
      { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ),
  );
  response.end("data: [DONE]\n\n");
}

export async function startModel(script) {
  const state = { requests: [], overflowed: false };
  const server = createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (data) => (raw += data));
    request.on("end", () => {
      if (!request.url.endsWith("/chat/completions")) {
        response.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw);
      // Title generation offers no tools.
      if (!body.tools?.length) {
        answer(response, { text: "Acceptance session" }, 0);
        return;
      }
      if (state.requests.length >= LIMIT) {
        state.overflowed = true;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "acceptance: runaway session" } }));
        return;
      }
      const step = script[state.requests.length] ?? { text: "Done." };
      state.requests.push({
        reply: step.tool ?? "text",
        messages: body.messages.map((message) => ({
          role: message.role,
          text: flatten(message.content),
        })),
      });
      answer(response, step, state.requests.length);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
