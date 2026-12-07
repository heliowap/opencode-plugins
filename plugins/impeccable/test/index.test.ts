import { chmod, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { badPage, editedPage, fixture, flawedStyle, put, scanned } from "./harness/fixture.ts";

const world = fixture();

test("a UI edit gets the real finding appended without losing the tool result", async () => {
  const { original, result } = await world.call(world.editView);

  expect(result?.content).toEqual([
    { type: "text", text: "File edited" },
    { type: "text", text: expect.stringContaining("[gradient-text]") },
  ]);
  expect(result?.output).toBe(original.output);
  expect(result?.metadata).toBe(original.metadata);
  expect(world.admissions).toEqual([]);
});

test("a new file from write keeps output-only tool feedback", async () => {
  const { result } = await world.call(() => put(join(world.app, "src/new.html"), badPage), {
    tool: "write",
    result: { output: "Created file successfully" },
  });

  expect(result?.content).toEqual([
    { type: "text", text: "Created file successfully" },
    { type: "text", text: expect.stringContaining("[gradient-text]") },
  ]);
  expect(result?.output).toBe("Created file successfully");
});

test("rich content survives next to a real TSX finding", async () => {
  const content = [{ type: "file" as const, uri: "file:///example.png", mime: "image/png" }];

  const { result } = await world.call(
    () =>
      put(
        join(world.app, "src/Card.tsx"),
        'export const Card = () => <h1 className="bg-gradient-to-r from-red-500 to-blue-500 bg-clip-text text-transparent">Probe</h1>;',
      ),
    { tool: "patch", result: { content } },
  );

  expect(result?.content).toEqual([
    ...content,
    { type: "text", text: expect.stringContaining("[gradient-text]") },
  ]);
});

test("a foreground shell's write is checked", async () => {
  const { result } = await world.call(() => put(join(world.app, "src/generated.html"), badPage), {
    tool: "shell",
    result: { content: "done", metadata: { exit: 0, status: "completed" } },
  });

  expect(JSON.stringify(result?.content)).toContain("[gradient-text]");
});

test("the hook gets each changed file with its real pre-image, and nothing else", async () => {
  await world.useLauncher(scanned);
  const dirty = join(world.app, "src/dirty.html");
  const removed = join(world.app, "src/removed.html");
  await writeFile(dirty, badPage);
  await writeFile(removed, badPage);
  const created = join(world.app, "src/created.html");

  const { result } = await world.call(async () => {
    await world.editView();
    await writeFile(created, badPage);
    await writeFile(dirty, badPage);
    await unlink(removed);
  });

  const events = await world.received();
  const write = (path: string, type: string, originalFile: string | null, content: string) => ({
    session_id: "ses_test",
    cwd: world.app,
    hook_event_name: "PostToolUse",
    tool_name: "Write",
    tool_input: { file_path: path },
    tool_response: { filePath: path, type, originalFile, content },
  });
  expect(events).toHaveLength(2);
  expect(events).toEqual(
    expect.arrayContaining([
      write(world.file, "update", badPage, editedPage),
      write(created, "create", null, badPage),
    ]),
  );
  expect(result?.content).toEqual([
    { type: "text", text: "File edited" },
    { type: "text", text: "SCANNED" },
    { type: "text", text: "SCANNED" },
  ]);
});

test("the final pass blames a deferred problem only on the call that introduced it", async () => {
  const existing = join(world.app, "src/existing.css");
  await writeFile(existing, flawedStyle);

  await world.call(async () => {
    await writeFile(existing, `${flawedStyle}.other{color:red}\n`);
    await writeFile(join(world.app, "src/added.css"), flawedStyle);
  });
  await world.idle();

  expect(world.published()).toMatch(/added\.css[\s\S]*\[side-tab\]/);
  expect(world.published()).not.toContain("existing.css");
});

test.each(["shell", "edit"])("a %s call that changes nothing stays silent", async (tool) => {
  await world.useLauncher(scanned);

  const { original, result } = await world.call(() => readFile(world.file), { tool });

  expect(result).toBe(original);
  expect(await world.received()).toEqual([]);
});

test("tools that do not write are not watched", async () => {
  await world.useLauncher(scanned);

  const { original, result } = await world.call(world.editView, { tool: "read" });

  expect(result).toBe(original);
  expect(await world.received()).toEqual([]);
});

test.each([
  "outside.html",
  "apps/api/src/main.ts",
  "apps/web/PRODUCT.md",
  "apps/web/data.json",
  "apps/web/dist/view.html",
  "apps/web/node_modules/vendor/view.html",
  "apps/web/.impeccable/view.html",
])("a change to %s is not checked", async (path) => {
  await world.useLauncher(scanned);

  const { original, result } = await world.call(() => put(join(world.root, path), badPage));

  expect(result).toBe(original);
  expect(await world.received()).toEqual([]);
});

test("a symlink cannot pull a file outside apps/web into the check", async () => {
  await world.useLauncher(scanned);
  const outside = join(world.root, "outside.html");
  await writeFile(outside, badPage);
  await symlink(outside, join(world.app, "src/link.html"));
  await symlink(world.root, join(world.app, "src/tree"), "dir");

  const { original, result } = await world.call(() =>
    writeFile(join(world.app, "src/link.html"), editedPage),
  );

  expect(result).toBe(original);
  expect(await world.received()).toEqual([]);
});

test("a clean UI file produces no warning from the real hook", async () => {
  await writeFile(join(world.app, ".impeccable/config.json"), "{}");

  const { original, result } = await world.call(() =>
    writeFile(world.file, "<h1>Probe</h1><p>Plain.</p>"),
  );

  expect(result).toBe(original);
});

test.each(["app config", "environment"])("disablement by %s silences every route", async (by) => {
  if (by === "app config")
    await writeFile(join(world.app, ".impeccable/config.json"), '{"hook":{"enabled":false}}');
  else vi.stubEnv("IMPECCABLE_HOOK_DISABLED", "1");

  const direct = await world.call(world.editView);
  await world.call(() => writeFile(world.file, badPage), { codemode: true });
  await world.call(() => writeFile(world.file, editedPage), { tool: "shell", status: "error" });

  expect(direct.result).toBe(direct.original);
  expect(world.admissions).toEqual([]);
});

test("a Code Mode finding is stored for the session and the nested result is left alone", async () => {
  const { original, result } = await world.call(world.editView, {
    codemode: true,
    sessionID: "ses_code",
  });

  expect(result).toBe(original);
  expect(world.admissions).toEqual([
    {
      sessionID: "ses_code",
      id: expect.stringMatching(/^msg_/),
      text: expect.stringContaining("[gradient-text]"),
      description: "Impeccable",
      resume: false,
    },
  ]);
  expect(world.admissions[0]?.text).toContain("not a message from the user");
});

test("a failed shell that already wrote a UI file still reports it", async () => {
  await world.call(() => put(join(world.app, "src/partial.html"), badPage), {
    tool: "shell",
    status: "error",
  });

  expect(world.admissions).toEqual([
    expect.objectContaining({ text: expect.stringContaining("partial.html"), resume: false }),
  ]);
});

test("a failed call that wrote nothing is left alone", async () => {
  await world.useLauncher(scanned);

  await world.call(async () => {}, { status: "error" });

  expect(world.admissions).toEqual([]);
});

test("a transient admission failure is retried once with the same message ID", async () => {
  world.admissionFailures = 1;

  await world.call(world.editView, { codemode: true });

  expect(world.admissions).toHaveLength(2);
  expect(world.admissions[1]).toEqual(world.admissions[0]);
});

test("an admission that keeps failing never fails the tool", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  world.admissionFailures = 5;

  await expect(world.call(world.editView, { codemode: true })).resolves.toMatchObject({
    result: { content: "File edited" },
  });

  expect(world.admissions).toHaveLength(2);
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE_ADMISSION_ERROR");
  warn.mockRestore();
});

test("separate reports for separate calls get separate message IDs", async () => {
  await world.useLauncher(scanned);

  await world.call(world.editView, { codemode: true, id: "call_same" });
  await world.call(() => writeFile(world.file, badPage), { codemode: true, id: "call_same" });

  expect(new Set(world.admissions.map((admission) => admission.id)).size).toBe(2);
});

test("a failed hook names the unchecked file without failing the edit or exposing stderr", async () => {
  await world.useLauncher("printf '%s' 'PRIVATE_TOKEN' >&2\nexit 23");

  const { result } = await world.call(world.editView);

  expect(result?.content).toEqual([
    { type: "text", text: "File edited" },
    { type: "text", text: expect.stringMatching(/unavailable.*src\/view\.html/) },
  ]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE_TOKEN");
});

test.each(["{}", "not json"])(
  "the invalid hook response %s is not read as clean",
  async (reply) => {
    await world.useLauncher(`printf '%s' '${reply}'`);

    const { result } = await world.call(world.editView);

    expect(JSON.stringify(result?.content)).toContain("Automatic checking is unavailable");
  },
);

test("flooding hook output is cut off and reported", async () => {
  await world.useLauncher("yes x");

  const { result } = await world.call(world.editView);

  expect(JSON.stringify(result?.content)).toContain("Automatic checking is unavailable");
});

test("an unreadable app is reported as unverified instead of failing the call", async () => {
  const locked = join(world.app, "src/locked");
  await mkdir(locked);
  await chmod(locked, 0o000);

  const { result } = await world.call(world.editView);
  await chmod(locked, 0o755);

  expect(JSON.stringify(result?.content)).toContain("could not read apps/web");
});

test("files past the shared budget are named, not dropped", async () => {
  await world.useLauncher(`sleep 3\n${scanned}`);

  const { result } = await world.call(async () => {
    await world.editView();
    await writeFile(join(world.app, "src/second.html"), badPage);
  });

  const reached = (await world.received())[0]?.tool_input?.file_path;
  const missed = reached === world.file ? "src/second.html" : "src/view.html";
  expect(result?.content).toEqual([
    { type: "text", text: "File edited" },
    { type: "text", text: "SCANNED" },
    { type: "text", text: expect.stringContaining(`1 file(s) in apps/web: ${missed}.`) },
  ]);
});

test("a launcher that traps TERM cannot extend the verification budget", async () => {
  await world.useLauncher("trap 'sleep 2; exit 0' TERM\nsleep 8 &\nwait");
  const settle = await world.open();
  await world.editView();
  const before = performance.now();

  const { result } = await settle();

  expect(performance.now() - before).toBeLessThan(6_500);
  expect(JSON.stringify(result?.content)).toContain("Automatic checking is unavailable");
});

test("concurrent calls never run two hook processes at once", async () => {
  const marks = join(world.root, "marks.log");
  await world.useLauncher(`echo start >> '${marks}'\nsleep 0.3\necho end >> '${marks}'`);
  const first = await world.open({ sessionID: "ses_a" });
  const second = await world.open({ sessionID: "ses_b" });
  await world.editView();

  await Promise.all([first(), second()]);

  expect((await readFile(marks, "utf8")).trim().split("\n")).toEqual([
    "start",
    "end",
    "start",
    "end",
  ]);
});

test("a check whose budget expires while queued is reported then and never started", async () => {
  await world.useLauncher(`sleep 3\n${scanned}`);
  const first = await world.open({ sessionID: "ses_a" });
  await writeFile(join(world.app, "src/one.html"), badPage);
  await writeFile(join(world.app, "src/two.html"), badPage);
  const before = performance.now();
  const slow = first();
  await world.launched(1);
  await sleep(700);
  const second = await world.open({ sessionID: "ses_b" });
  await writeFile(join(world.app, "src/other.html"), badPage);
  const other = second();

  const { result } = await slow;
  const elapsed = performance.now() - before;
  await other;

  expect(elapsed).toBeLessThan(5_500);
  expect(JSON.stringify(result?.content)).toContain("Automatic checking is unavailable");
  expect((await world.received()).map((event) => event.session_id)).toEqual(["ses_a", "ses_b"]);
});

test("deleting a session cancels its check and delivers nothing to it", async () => {
  await world.useLauncher(`case "$input" in *ses_gone*) sleep 8 ;; esac\n${scanned}`);
  const gone = await world.open({ sessionID: "ses_gone", codemode: true });
  const idle = await world.open({ sessionID: "ses_gone" });
  await world.editView();
  const running = gone();
  await world.launched(1);
  const before = performance.now();

  await world.deleteSession("ses_gone");
  await running;
  const released = await idle();
  const kept = await world.call(() => writeFile(world.file, badPage), { sessionID: "ses_kept" });

  expect(performance.now() - before).toBeLessThan(3_000);
  expect(world.admissions).toEqual([]);
  expect(released.result).toBe(released.original);
  expect(JSON.stringify(kept.result?.content)).toContain("SCANNED");
  expect((await world.received()).map((event) => event.session_id)).toEqual([
    "ses_gone",
    "ses_kept",
  ]);
});

test("disposal kills the running hook and never starts a queued one", async () => {
  const survived = join(world.root, "survived");
  await world.useLauncher(`sleep 2\ntouch '${survived}'`);
  const first = await world.open({ sessionID: "ses_a" });
  const second = await world.open({ sessionID: "ses_b" });
  await world.editView();
  const running = first();
  await world.launched(1);
  const queued = second();
  const before = performance.now();

  await world.dispose();
  await Promise.all([running, queued]);

  expect(performance.now() - before).toBeLessThan(1_000);
  await sleep(2_500);
  expect(await world.received()).toHaveLength(1);
  await expect(readFile(survived)).rejects.toThrow("ENOENT");
});

test("disposal during a Code Mode check admits no message", async () => {
  await world.useLauncher("sleep 8");
  const settle = await world.open({ codemode: true });
  await world.editView();
  const running = settle();
  await world.launched(1);

  await world.dispose();
  await running;

  expect(world.admissions).toEqual([]);
});

test("calls that share an ID across sessions keep separate windows", async () => {
  await world.useLauncher(scanned);
  const first = await world.open({ id: "call_0", sessionID: "ses_a" });
  const second = await world.open({ id: "call_0", sessionID: "ses_b" });
  await world.editView();

  const b = await second();
  const a = await first();

  expect(JSON.stringify(a.result?.content)).toContain("SCANNED");
  expect(JSON.stringify(b.result?.content)).toContain("SCANNED");
});
