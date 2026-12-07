import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { badPage, fixture, flawedStyle, put, scanned } from "./harness/fixture.ts";

const world = fixture();

const engineWithFinalPass = (stop: string) =>
  world.useLauncher(`case "$input" in\n*'"Stop"'*) ${stop} ;;\n*) ${scanned} ;;\nesac`);
const finalReport = `printf '%s' '{"hookSpecificOutput":{"additionalContext":"FINAL"}}'`;

const addStyle = (name: string) => () => put(join(world.app, `src/${name}.css`), flawedStyle);
const stored = () => world.stored.get("prompt:ses_test");

test("the final pass uses the official Stop protocol", async () => {
  await engineWithFinalPass(finalReport);

  await world.idle();

  expect(await world.received()).toEqual([
    { session_id: "ses_test", cwd: world.app, hook_event_name: "Stop", stop_hook_active: false },
  ]);
  expect(world.admissions).toEqual([
    {
      sessionID: "ses_test",
      id: expect.stringMatching(/^msg_/),
      text: expect.stringContaining("FINAL"),
      description: "Impeccable",
      resume: false,
    },
  ]);
});

test("a deferred finding continues the session once, and a new prompt re-arms", async () => {
  await world.prompt("msg_one");
  const { original, result } = await world.call(addStyle("first"));
  expect(result).toBe(original);

  await world.idle();
  await world.call(addStyle("second"));
  await world.idle();

  expect(world.admissions).toHaveLength(1);
  expect(world.published()).toMatch(/first\.css[\s\S]*\[side-tab\]/);
  expect(world.published()).not.toContain("second.css");

  await world.prompt("msg_two");
  await world.idle();

  expect(world.admissions).toHaveLength(2);
  expect(world.admissions[1]?.text).toContain("second.css");
});

test("a final pass that finds nothing spends no budget", async () => {
  await world.prompt("msg_one");
  await world.call(() => put(join(world.app, "src/clean.css"), "p{max-width:60ch}\n"));
  await world.idle();
  expect(world.admissions).toEqual([]);

  await world.call(addStyle("later"));
  await world.idle();

  expect(world.admissions).toHaveLength(1);
});

test.each(["the same prompt admitted again", "a plugin reload", "both"])(
  "%s does not re-arm the continuation",
  async (event) => {
    await engineWithFinalPass(finalReport);
    await world.prompt("msg_one");
    await world.idle();

    if (event !== "the same prompt admitted again") await world.reload();
    if (event !== "a plugin reload") await world.prompt("msg_one");
    await world.idle();

    expect(world.admissions).toHaveLength(1);
    expect(stored()).toEqual({ id: "msg_one", continued: true });
  },
);

test("a prompt admitted while an older final pass finishes keeps its own continuation", async () => {
  await engineWithFinalPass(`sleep 1; ${finalReport}`);
  await world.prompt("msg_one");
  const older = world.idle();
  await world.launched(1);

  await world.prompt("msg_two");
  await older;

  expect(stored()).toEqual({ id: "msg_two", continued: false });
  await world.idle();
  expect(world.admissions).toHaveLength(2);
  expect(stored()).toEqual({ id: "msg_two", continued: true });
});

test("each session has its own budget, and deletion removes it", async () => {
  await engineWithFinalPass(finalReport);

  await world.idle("ses_a");
  await world.idle("ses_b");
  await world.deleteSession("ses_a");

  expect(world.admissions.map((admission) => admission.sessionID)).toEqual(["ses_a", "ses_b"]);
  expect([...world.stored.keys()]).toEqual(["prompt:ses_b"]);
});

test("a final pass that fails says so once and never fails the execution", async () => {
  await engineWithFinalPass("printf '%s' 'PRIVATE_TOKEN' >&2; exit 23");
  await world.prompt("msg_one");
  await world.call(world.editView);

  await world.idle();
  await world.idle();

  expect(world.admissions).toHaveLength(1);
  expect(world.published()).toContain("automatic final pass did not finish");
  expect(world.published()).not.toContain("PRIVATE_TOKEN");
});

test("a broken engine stays silent in a session that never touched the app", async () => {
  await world.useLauncher("exit 23");

  await world.idle();

  expect(world.admissions).toEqual([]);
});

test("a failed admission of the final report is retried once with the same ID", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await engineWithFinalPass(finalReport);
  world.admissionFailures = 5;

  await expect(world.idle()).resolves.toBeUndefined();

  expect(world.admissions).toHaveLength(2);
  expect(world.admissions[1]).toEqual(world.admissions[0]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
  warn.mockRestore();
});

const noContext = {
  type: "text",
  text: expect.stringContaining("Could not generate the project context"),
};

test.each([
  ["storageBroken", []],
  ["entriesBroken", [noContext]],
] as const)(
  "with %s, no hook fails the prompt, the tool or the execution",
  async (fault, notices) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    world[fault] = true;

    await expect(world.prompt("msg_one")).resolves.toBeUndefined();
    await expect(world.call(world.editView)).resolves.toMatchObject({
      result: {
        content: [
          { type: "text", text: "File edited" },
          { type: "text", text: expect.stringContaining("[gradient-text]") },
          ...notices,
        ],
      },
    });
    await expect(world.idle()).resolves.toBeUndefined();

    expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
    warn.mockRestore();
  },
);

test("files past the final pass's cap are named, and only when they changed", async () => {
  for (let first = 10; first < 32; first += 2)
    await world.call(async () => {
      await addStyle(`f${first}`)();
      await addStyle(`f${first + 1}`)();
    });

  await world.idle();
  await world.prompt("msg_two");
  await world.idle();

  expect(world.admissions).toHaveLength(1);
  expect(world.published()).toContain("left 2 out in apps/web: src/f30.css, src/f31.css.");
});

test.each(["app config", "environment"])(
  "disablement by %s silences the final pass but not project context",
  async (by) => {
    if (by === "app config")
      await writeFile(join(world.app, ".impeccable/config.json"), '{"hook":{"enabled":false}}');
    else vi.stubEnv("IMPECCABLE_HOOK_DISABLED", "1");

    await world.call(addStyle("silent"));
    await world.idle();

    expect(world.admissions).toEqual([]);
    expect(world.context()).toContain("Calm and dense.");
  },
);

test("a shell write made while correcting still gets its immediate check", async () => {
  await world.prompt("msg_one");
  await world.call(addStyle("first"));
  await world.idle();

  const { result } = await world.call(() => put(join(world.app, "src/fix.html"), badPage), {
    tool: "shell",
  });

  expect(JSON.stringify(result?.content)).toContain("[gradient-text]");
});

test("the final pass does not wait for a shell that never ends", async () => {
  await world.call(addStyle("first"));
  await world.background("sh_server");

  await world.idle("ses_test", ["sh_server"]);

  expect(world.published()).toContain("[side-tab]");
});

test.each(["subagent", "codemode"])(
  "a session waiting for its own %s job keeps its final pass for the end",
  async (kind) => {
    await world.prompt("msg_one");
    await world.call(addStyle("before"));

    await world.idle("ses_test", [{ kind, sessionID: "ses_test" }]);

    expect(world.admissions).toEqual([]);
    expect(stored()).toEqual({ id: "msg_one", continued: false });
    await world.call(addStyle("after"));
    await world.idle();
    expect(world.admissions).toHaveLength(1);
    expect(world.published()).toContain("before.css");
    expect(world.published()).toContain("after.css");
  },
);

test.each([
  ["a descendant's subagent job", { kind: "subagent", sessionID: "ses_child" }],
  ["a descendant's codemode job", { kind: "codemode", sessionID: "ses_child" }],
  ["its own image job", { kind: "image", sessionID: "ses_test" }],
  ["its own video job", { kind: "video", sessionID: "ses_test" }],
])("%s does not delay the final pass", async (_, job) => {
  await world.call(addStyle("first"));

  await world.idle("ses_test", [job]);

  expect(world.published()).toContain("[side-tab]");
});

test("an ended shell is checked while a subagent still runs, and the final pass waits", async () => {
  await world.prompt("msg_one");
  await world.background("sh_1");
  await put(join(world.app, "src/late.html"), badPage);
  await put(join(world.app, "src/late.css"), flawedStyle);

  await world.idle("ses_test", [{ kind: "subagent", sessionID: "ses_test" }]);

  expect(world.published()).toMatch(/late\.html[\s\S]*\[gradient-text\]/);
  expect(world.published()).not.toContain("[side-tab]");
  expect(stored()).toEqual({ id: "msg_one", continued: false });
  await world.idle();
  expect(world.admissions).toHaveLength(2);
  expect(world.admissions[1]?.text).toMatch(/late\.css[\s\S]*\[side-tab\]/);
});

test("a background shell's later write is checked when the shell ends", async () => {
  await world.prompt("msg_one");
  await world.background("sh_1");
  await world.idle("ses_test", ["sh_1"]);
  expect(world.admissions).toEqual([]);

  await put(join(world.app, "src/late.html"), badPage);
  await put(join(world.app, "src/late.css"), flawedStyle);
  await world.idle();

  expect(world.admissions).toHaveLength(1);
  expect(world.published()).toMatch(/late\.html[\s\S]*\[gradient-text\]/);
  expect(world.published()).toMatch(/late\.css[\s\S]*\[side-tab\]/);
});

test("an ended shell is still checked after the budget was used", async () => {
  await world.prompt("msg_one");
  await world.call(addStyle("first"));
  await world.idle();
  await world.background("sh_1");
  await put(join(world.app, "src/late.html"), badPage);

  await world.idle();
  await world.idle();

  expect(world.admissions).toHaveLength(2);
  expect(world.admissions[1]?.text).toMatch(/late\.html[\s\S]*\[gradient-text\]/);
});

test("a shell that outlives your next message is still checked", async () => {
  await world.prompt("msg_one");
  await world.background("sh_1");
  await world.prompt("msg_two");
  await put(join(world.app, "src/late.html"), badPage);

  await world.idle();

  expect(world.published()).toContain("late.html");
});

test("an ended shell sends the pre-image from its start, and only files not yet checked", async () => {
  await world.useLauncher(scanned);
  const early = join(world.app, "src/early.html");
  await world.background("sh_1", {}, () => put(early, badPage));
  await world.call(world.editView);
  await put(early, "<p>rewritten</p>");

  await world.idle();

  const checks = (await world.received()).filter((event) => event.hook_event_name !== "Stop");
  expect(checks.map((event) => event.tool_input?.file_path)).toEqual([early, world.file, early]);
  expect(checks[2]?.tool_response).toEqual({
    filePath: early,
    type: "create",
    originalFile: null,
    content: "<p>rewritten</p>",
  });
});

test("a deleted session's background shell is released", async () => {
  await world.useLauncher(scanned);
  await world.background("sh_1");
  await put(join(world.app, "src/late.html"), badPage);

  await world.deleteSession("ses_test");
  await world.idle();

  expect((await world.received()).map((event) => event.hook_event_name)).toEqual(["Stop"]);
});

test.each(["grep", "read"])(
  "a leftover window is not consumed by a later %s with the same call ID",
  async (tool) => {
    await world.useLauncher(scanned);
    await world.open({ id: "call_0" });
    await world.editView();

    const { original, result } = await world.call(async () => {}, { tool, id: "call_0" });

    expect(result).toBe(original);
    expect(await world.received()).toEqual([]);
  },
);

test.each(["dispose", "delete"] as const)(
  "%s during the final pass publishes nothing and spends no budget",
  async (how) => {
    await engineWithFinalPass(`sleep 8; ${finalReport}`);
    await world.prompt("msg_one");
    await world.call(world.editView);
    const before = performance.now();
    const running = world.idle();
    await world.launched(2);

    await (how === "dispose" ? world.dispose() : world.deleteSession("ses_test"));
    await running;

    expect(performance.now() - before).toBeLessThan(4_000);
    expect(world.admissions).toEqual([]);
    expect(stored()).toEqual(how === "dispose" ? { id: "msg_one", continued: false } : undefined);
  },
);

test("an unloaded instance publishes and attaches nothing", async () => {
  await engineWithFinalPass(finalReport);

  await world.dispose();
  await world.idle();
  await world.read("apps/web/src/view.html", badPage);

  expect(world.admissions).toEqual([]);
  expect(world.context()).toBeUndefined();
  expect(await world.received()).toEqual([]);
});

test("the final pass's budget includes the wait for the engine", async () => {
  await world.useLauncher(
    `case "$input" in\n*'"Stop"'*) sleep 3; ${finalReport} ;;\n*) sleep 4 ;;\nesac`,
  );
  await world.writeEngineCache([world.file]);
  const settle = await world.open({ sessionID: "ses_busy" });
  await world.editView();
  const busy = settle();
  await world.launched(1);
  const before = performance.now();

  await world.idle();
  await busy;

  expect(performance.now() - before).toBeLessThan(5_500);
  expect(world.published()).toContain("automatic final pass did not finish");
});
