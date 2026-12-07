// The two notices that depend on the engine's private record, against both real engines.
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { fixture, flawedStyle, put, scanned } from "./harness/fixture.ts";
import { otherEngine } from "./harness/skill.ts";

const world = fixture();

const addStyle = (name: string) => put(join(world.app, `src/${name}.css`), flawedStyle);
const leftOut = "left 2 out in apps/web: src/f30.css, src/f31.css.";

async function editTwentyTwoFiles() {
  for (let first = 10; first < 32; first += 2)
    await world.call(async () => {
      await addStyle(`f${first}`);
      await addStyle(`f${first + 1}`);
    });
}

/** The project cache keeps eight sessions. */
async function editInNineOtherSessions() {
  for (let other = 0; other < 9; other++)
    await world.call(() => addStyle(`other${other}`), { sessionID: `ses_${other}` });
}

const said = (sessionID: string) =>
  world.admissions
    .filter((admission) => admission.sessionID === sessionID)
    .map((admission) => admission.text)
    .join("\n");

// Each case spawns some thirty engine processes.
describe.each([
  ["0.1.36", "", false],
  ["0.1.38", otherEngine, true],
])("engine %s", { timeout: 40_000 }, (_, binary, remembersEvictedSessions) => {
  test("reports its findings and the files past the final pass's cap", async () => {
    vi.stubEnv("IMPECCABLE_BIN", binary);
    await editTwentyTwoFiles();

    await world.idle();

    expect(said("ses_test")).toContain("f29.css");
    expect(said("ses_test")).toContain("[side-tab]");
    expect(said("ses_test")).toContain(leftOut);
  });

  test(`after nine other sessions it ${remembersEvictedSessions ? "still covers" : "has forgotten"} this one`, async () => {
    vi.stubEnv("IMPECCABLE_BIN", binary);
    await editTwentyTwoFiles();
    await editInNineOtherSessions();

    await world.idle();
    await world.idle("ses_8");

    expect(said("ses_8")).toContain("other8.css");
    expect(said("ses_test").includes("[side-tab]")).toBe(remembersEvictedSessions);
    expect(said("ses_test").includes(leftOut)).toBe(remembersEvictedSessions);
  });
});

test.each([
  ["0.1.36", true],
  ["0.2.0", false],
])("with engine %s the private cache is read: %s", async (version, read) => {
  world.engineVersion = version;
  await world.useLauncher(scanned);
  await editTwentyTwoFiles();
  await world.writeEngineCache(
    Array.from({ length: 22 }, (_, index) => join(world.app, `src/f${index + 10}.css`)),
  );

  await world.idle();

  expect(said("ses_test")).toContain("SCANNED");
  expect(said("ses_test").includes(leftOut)).toBe(read);
});
