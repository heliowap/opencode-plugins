import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listPlugins } from "../install.ts"
import { OVERRIDES } from "../scripts/ci-matrix.ts"

const root = join(import.meta.dir, "..")
const script = join(root, "scripts/ci-matrix.ts")
const dirs = (await listPlugins()).map((plugin) => plugin.name)

type Row = { name: string; runner: string; bun: string; opencode: string; test: string }

async function run(args: string[], stdin = "", env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", script, ...args], {
    stdin: new Response(stdin),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  })
  const out = await new Response(proc.stdout).text()
  const code = await proc.exited
  const lines = Object.fromEntries(
    out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  )
  const plugins: string[] = JSON.parse(lines.plugins ?? "null")
  const matrix: { include: Row[] } = JSON.parse(lines.matrix ?? "null")
  return { code, plugins, rows: matrix.include }
}

describe("ci-matrix", () => {
  test("discovers sorted plugins including known ones", () => {
    expect(dirs).toEqual([...dirs].sort())
    for (const known of ["goal", "redact-secrets"]) expect(dirs).toContain(known)
  })

  test("never writes to GITHUB_OUTPUT itself", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ci-matrix-"))
    const out = join(tmp, "output")
    try {
      const r = await run(["--all"], "", { GITHUB_OUTPUT: out })
      expect(r.code).toBe(0)
      expect(existsSync(out)).toBe(false)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("plugins/<n>/... selects plugin n only", async () => {
    const r = await run([], "plugins/goal/src/index.ts\nplugins/goal/README.md\nplugins/tps-meter/package.json\n")
    expect(r.code).toBe(0)
    expect(r.plugins).toEqual(["goal", "tps-meter"])
    expect(r.rows.map((row) => row.name)).toEqual(["goal", "tps-meter"])
  })

  test("workflow changes select every plugin", async () => {
    const r = await run([], ".github/workflows/ci.yml\n")
    expect(r.plugins).toEqual(dirs)
  })

  test("scripts/ci-matrix.ts selects every plugin", async () => {
    const r = await run([], "scripts/ci-matrix.ts\n")
    expect(r.plugins).toEqual(dirs)
  })

  test("--all selects every plugin without reading stdin", async () => {
    const r = await run(["--all"])
    expect(r.plugins).toEqual(dirs)
  })

  test("other paths select nothing", async () => {
    const r = await run([], "README.md\ninstall.ts\ntest/install.test.ts\nplugins/unknown/x.ts\n")
    expect(r.plugins).toEqual([])
    expect(r.rows).toEqual([])
    expect((await run([], "install.ts\nplugins/tps-meter/src/a.ts\n")).plugins).toEqual(["tps-meter"])
  })

  test("defaults apply to plugins without overrides", async () => {
    const r = await run([], "plugins/base-check/src/index.ts\n")
    expect(r.rows).toEqual([
      { name: "base-check", runner: "ubuntu-latest", bun: "1.4.3", opencode: "", test: "bun run test" },
    ])
  })

  test("a plugin without a test script gets an empty test", async () => {
    const probe = join(root, "plugins", "notest-fixture")
    mkdirSync(probe, { recursive: true })
    await Bun.write(join(probe, "package.json"), JSON.stringify({ name: "notest-fixture", scripts: {} }))
    try {
      const r = await run([], "plugins/notest-fixture/src/index.ts\nplugins/base-check/src/index.ts\n")
      expect(r.rows.map((row) => [row.name, row.test])).toEqual([
        ["base-check", "bun run test"],
        ["notest-fixture", ""],
      ])
    } finally {
      rmSync(probe, { recursive: true, force: true })
    }
  })

  test("overrides preserve plugin-specific CI checks", async () => {
    const r = await run(["--all"])
    const by = Object.fromEntries(r.rows.map((row) => [row.name, row]))
    expect(by.goal).toMatchObject({ bun: "1.4.0", test: "bun test --coverage" })
    expect(by["cliproxy-quota"]).toMatchObject({ bun: "1.4.0", test: "bun run test && bun script/check-tests.ts" })
    expect(by["protect-agents-md"]).toMatchObject({ runner: "macos-latest", opencode: "2.0.32", bun: "1.4.3" })
  })

  test("model-policy runs its host suite against an installed OpenCode", async () => {
    const r = await run([], "plugins/model-policy/src/background.ts\n")
    expect(r.rows).toEqual([
      { name: "model-policy", runner: "ubuntu-latest", bun: "1.4.3", opencode: "2.2.5", test: "bun run test && bun run test:host" },
    ])
  })

  test("emits goal_runtime and goal_mutation outputs", async () => {
    const outputs = async (stdin: string, args: string[] = []) => {
      const proc = Bun.spawn(["bun", script, ...args], { stdin: new Response(stdin), stdout: "pipe", stderr: "pipe" })
      const out = (await new Response(proc.stdout).text()).split("\n")
      await proc.exited
      return out.filter((line) => line.startsWith("goal_"))
    }
    expect(await outputs("plugins/goal/README.md\n")).toEqual(["goal_runtime=false", "goal_mutation=false"])
    expect(await outputs("plugins/goal/host/loop.test.ts\n")).toEqual(["goal_runtime=true", "goal_mutation=false"])
    expect(await outputs("plugins/goal/src/a.ts\n")).toEqual(["goal_runtime=true", "goal_mutation=true"])
    expect(await outputs("", ["--all"])).toEqual(["goal_runtime=true", "goal_mutation=false"])
    expect(await outputs("", ["--all", "--with-mutation"])).toEqual(["goal_runtime=true", "goal_mutation=true"])
  })

  test("every override key is a plugins/ directory", () => {
    for (const key of Object.keys(OVERRIDES)) expect(dirs).toContain(key)
  })
})
