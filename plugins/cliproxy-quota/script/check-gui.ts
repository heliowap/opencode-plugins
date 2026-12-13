import assert from "node:assert/strict"
import * as hostGui from "@opencode/plugin/gui"
import type { ComposerModel, ComposerPill, MountedSession, Plugin, SessionScreen } from "@opencode/plugin/gui"
import * as hostRpc from "@opencode/plugin/rpc"
import * as effect from "effect"
import * as solid from "solid-js"
import server from "../index.ts"
import type { QuotaRpc, ResetList, ResetOutcome, ResetSource, SelectedQuota, Selection } from "../src/rpc.ts"

const gui = process.argv.includes("--built")
  ? await readBundle()
  : (await import("../src/gui.tsx")).default
const setup = gui.setup
assert.ok(setup, "the GUI export must define a window setup")
const selected = await startQuotaServer()
const received: { selection: Selection; location: unknown; signal: AbortSignal; reply: Promise<SelectedQuota> }[] = []
const links: string[] = []
const usageRequests: unknown[] = []
const resetOptions: { title: string; group?: string }[][] = []
const confirmations: string[] = []
const alerts: string[] = []
let confirmReset = false
let hasGo = true
let nextReply: Promise<SelectedQuota> | undefined
const remote = {
  id: "fixture-remote",
  client: {
    rpc(definition: { id: string }) {
      assert.equal(definition.id, "cliproxy.quota")
      return {
        selected(selection: Selection, options: { location: unknown; signal: AbortSignal }) {
          const reply = nextReply ?? selected.call(selection, options.signal)
          nextReply = undefined
          received.push({ selection, location: options.location, signal: options.signal, reply })
          return reply
        },
        listResets(input: { source: ResetSource }, options: { location: unknown; signal: AbortSignal }) {
          assert.deepEqual(options.location, { directory: "/fixture/remote" })
          return selected.listResets(input, options.signal)
        },
        redeemReset(input: { ticket: string }, options: { location: unknown; signal: AbortSignal }) {
          assert.deepEqual(options.location, { directory: "/fixture/remote" })
          return selected.redeemReset(input, options.signal)
        },
      }
    },
    experimental: {
      usage: {
        async limits(input: { location: unknown }, options: { signal: AbortSignal }) {
          options.signal.throwIfAborted()
          usageRequests.push(input.location)
          const resetsAt = Date.now() + 55_000
          const go = {
            rolling: { percent: 32, limited: false, resetsAt },
            weekly: { percent: 100, limited: true, resetsAt },
            monthly: { percent: 57, limited: false, resetsAt },
          }
          return {
            data: {
              workspace: { id: "fixture-workspace", name: "Fixture workspace" },
              ...(hasGo && { go }),
              budgets: [],
            },
          }
        },
      },
    },
  },
  data: { on: () => () => {} },
}
const session = {
  id: "fixture-session",
  visit: {},
  directory: "/fixture/remote",
  location: { directory: "/fixture/remote" },
  server: remote,
} as unknown as MountedSession
const [model, setModel] = solid.createSignal<ComposerModel>({ providerID: "fixture-proxy", modelID: "codex/example" })
const screen = { composer: { model } } as SessionScreen
const pills: ComposerPill[] = []

const dispose = solid.createRoot((dispose) => {
  const context = {
    signal: new AbortController().signal,
    add(registry: typeof hostGui.ComposerPill, pill: ComposerPill) {
      assert.equal(registry, hostGui.ComposerPill)
      pills.push(pill)
    },
    get client() {
      throw new Error("quota must use the active session server, rather than the desktop sidecar")
    },
    sessions: { current: () => session },
    screen: { current: () => screen },
    system: { openExternal: (url: string) => links.push(url) },
    dialogs: {
      select: async <T>(input: { options: { title: string; group?: string; value: T }[] }) => {
        resetOptions.push(input.options.map(({ title, group }) => ({ title, group })))
        return input.options[0]?.value
      },
      confirm: async (input: { description: string }) => {
        confirmations.push(input.description)
        return confirmReset
      },
      alert: async (input: { title: string }) => { alerts.push(input.title) },
    },
    t: (key: string) => gui.i18n?.en[key] ?? key,
  } as unknown as Parameters<typeof setup>[0]
  setup(context)
  return dispose
})

try {
  const first = await reply()
  assert.equal(show()?.label, "5h 58% · wk 14% left")
  assert.equal(show()?.tone, "warning")
  assert.equal(show()?.rows?.some((row) => row.label === "conta-1"), true)
  assert.equal(show()?.rows?.some((row) => row.label === "Codex limit resets"), true)
  assert.equal(show()?.rows?.find((row) => row.label === "5h 58% left")?.detail, "Resets in <1m")
  assert.deepEqual(received.map(({ selection, location }) => ({ selection, location })), [
    { selection: { providerID: "fixture-proxy", modelID: "codex/example" }, location: { directory: "/fixture/remote" } },
  ])

  await runRow("Codex limit resets")
  assert.deepEqual(resetOptions, [[{ title: "Full reset", group: "conta-1" }]])
  assert.match(confirmations[0] ?? "", /conta-1 · Full reset\nThis uses one saved reset/)
  assert.deepEqual(selected.redemptions, [])
  confirmReset = true
  await runRow("Codex limit resets")
  assert.deepEqual(alerts, ["Usage reset applied"])
  assert.equal(selected.redemptions.length, 1)
  await reply()

  const initialClient = remote.client
  let reconnectedCalls = 0
  remote.client = {
    ...initialClient,
    rpc(spec) {
      reconnectedCalls++
      return initialClient.rpc(spec)
    },
  }
  runRow("Refresh quota")
  await reply()
  assert.equal(show()?.label, "5h 58% · wk 14% left")
  assert.equal(reconnectedCalls, 1, "refresh uses the replacement client for the same session")
  remote.client = initialClient

  const obsolete = Promise.withResolvers<SelectedQuota>()
  nextReply = obsolete.promise
  runRow("Refresh quota")
  const old = received.at(-1)
  assert.ok(old)
  assert.equal(show()?.label, "5h 58% · wk 14% left")
  assert.equal(show()?.rows?.find((row) => row.label === "Refresh quota")?.detail, "Checking…")

  setModel({ providerID: "unrelated", modelID: "codex/example" })
  assert.equal(old.signal.aborted, true)
  assert.deepEqual(await reply(), { intervalMs: 60_000 })
  obsolete.resolve(first)
  await Bun.sleep(0)
  assert.equal(show(), undefined)

  const failed = Promise.withResolvers<SelectedQuota>()
  nextReply = failed.promise
  setModel({ providerID: "fixture-proxy", modelID: "codex/retry" })
  failed.reject(new Error("synthetic transport failure"))
  await Bun.sleep(0)
  assert.equal(show()?.label, "Quota unavailable")

  const retry = Promise.withResolvers<SelectedQuota>()
  nextReply = retry.promise
  runRow("Refresh quota")
  assert.equal(show()?.rows?.find((row) => row.label === "Refresh quota")?.detail, "Checking…", "the retry stays visible")
  retry.resolve(first)
  await reply()
  assert.equal(show()?.label, "5h 58% · wk 14% left")

  const missing = Promise.withResolvers<SelectedQuota>()
  nextReply = missing.promise
  setModel({ providerID: "unrelated", modelID: "codex/example" })
  missing.reject({ type: "rpc.unavailable", message: "Quota RPC not installed" })
  await Bun.sleep(0)
  assert.equal(show(), undefined, "a session server without the quota RPC does not show a quota pill")

  setModel({ providerID: "openai", modelID: "gpt-5.3" })
  await reply()
  assert.equal(show()?.label, "ChatGPT usage")
  runRow("Open ChatGPT usage settings")
  assert.deepEqual(links, ["https://chatgpt.com/settings/usage"])

  setModel({ providerID: "fixture-proxy", modelID: "claude-sonnet" })
  await reply()
  runRow("Open Claude usage settings")
  assert.deepEqual(links, ["https://chatgpt.com/settings/usage", "https://claude.ai/settings/usage"])

  setModel({ providerID: "fixture-proxy", modelID: "codex/direct" })
  await reply()
  assert.equal(show(), undefined, "a model can override its provider's proxy endpoint")

  setModel({ providerID: "unrelated", modelID: "codex/proxied" })
  await reply()
  assert.equal(show()?.label, "5h 58% · wk 14% left", "a model can opt into the proxy")

  setModel({ providerID: "fixture-proxy", modelID: "codex/example", variant: "direct" })
  await reply()
  assert.equal(show(), undefined, "the selected variant can override the model endpoint")
  setModel({ providerID: "fixture-proxy", modelID: "codex/example", variant: "inherit" })
  await reply()
  assert.equal(show()?.label, "5h 58% · wk 14% left", "a variant without an endpoint inherits the model endpoint")

  setModel({ providerID: "opencode-go", modelID: "kimi-k3" })
  await reply()
  assert.equal(show()?.label, "5h 68% · wk 0% · mo 43% left")
  assert.equal(show()?.tone, "danger")
  assert.equal(show()?.rows?.some((row) => row.label === "Fixture workspace"), true)
  assert.deepEqual(usageRequests, [{ directory: "/fixture/remote" }])

  setModel({ providerID: "opencode", modelID: "gpt-6-luna" })
  await reply()
  assert.equal(show(), undefined, "a general Console model does not use Go allowance")
  assert.equal(usageRequests.length, 1)

  hasGo = false
  setModel({ providerID: "opencode-go", modelID: "kimi-k3" })
  await reply()
  assert.equal(show(), undefined, "a Console workspace without Go meters does not show a quota pill")
  assert.equal(usageRequests.length, 2)
} finally {
  dispose()
  await selected.close()
}

console.log("Desktop quota: remote refresh, model and variant endpoints, Codex resets, Claude and ChatGPT settings, and Console Go passed")

function show() {
  return pills[0]?.show({ session, screen })
}

function runRow(label: string) {
  const row = show()?.rows?.find((row) => row.label === label)
  assert.ok(row?.run, `${label} must be actionable`)
  return row.run()
}

async function reply() {
  const call = received.at(-1)
  assert.ok(call)
  const result = await call.reply
  await Bun.sleep(0)
  return result
}

type Handler = (input: Selection, context: { signal: AbortSignal }) => Promise<SelectedQuota>
type ListResets = (input: { source: ResetSource }, context: { signal: AbortSignal }) => Promise<ResetList>
type RedeemReset = (input: { ticket: string }, context: { signal: AbortSignal }) => Promise<{ outcome: ResetOutcome }>

async function startQuotaServer() {
  process.env.CLIPROXY_MANAGEMENT_KEY = "fixture-management-key"
  const redemptions: string[] = []
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      assert.equal(request.headers.get("X-Management-Key"), "fixture-management-key")
      const path = new URL(request.url).pathname
      if (path === "/v8/management/requests/api-call") {
        const call = await request.json() as { auth_index: string; method: string; url: string; data?: string }
        assert.equal(call.auth_index, "fixture-codex-index")
        if (call.url === "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits") {
          assert.equal(call.method, "GET")
          return Response.json({ status_code: 200, body: JSON.stringify({ available_count: 1, credits: [
            { id: "fixture-credit", title: "Full reset", status: "available", expires_at: new Date(Date.now() + 60_000).toISOString() },
            { id: "used-credit", title: "Used reset", status: "redeemed" },
            { id: "expired-credit", title: "Expired reset", status: "available", expires_at: "2000-01-01T00:00:00Z" },
          ] }) })
        }
        if (call.url === "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume") {
          assert.equal(call.method, "POST")
          const input = JSON.parse(call.data ?? "")
          assert.equal(input.credit_id, "fixture-credit")
          assert.match(input.redeem_request_id, /^[0-9a-f-]{36}$/)
          redemptions.push(input.redeem_request_id)
          return Response.json({ status_code: 200, body: JSON.stringify({ code: "reset" }) })
        }
        assert.equal(call.url, "https://chatgpt.com/backend-api/wham/usage")
        return Response.json({ status_code: 503, body: "{}" })
      }
      assert.equal(path, "/v8/management/credentials")
      return Response.json({
        files: [{
          provider: "codex",
          auth_index: "fixture-codex-index",
          label: "conta-1",
          quota: {
            signals: {
              "X-Codex-Primary-Used-Percent": "42",
              "X-Codex-Primary-Reset-At": String(Math.floor(Date.now() / 1000) + 55),
              "X-Codex-Secondary-Used-Percent": "86",
            },
          },
        }],
      })
    },
  })
  const registered: { spec?: typeof QuotaRpc; selected?: Handler; listResets?: ListResets; redeemReset?: RedeemReset } = {}
  process.env.CLIPROXY_URL = proxy.url.origin
  const proxied = `${proxy.url.origin}/v1`
  const direct = "https://upstream.example.invalid/v1"
  const context = {
    options: {},
    integration: {
      connection: {
        active: async (integration: string) => integration === "openai" ? { type: "credential", method: "oauth" } : undefined,
        resolve: async () => ({ type: "oauth", methodID: "chatgpt-token-sharing", access: "fixture-oauth-token" }),
      },
    },
    provider: {
      get: async ({ providerID }: { providerID: string }) => ({
        data: {
          id: providerID,
          integrationID: providerID === "opencode" || providerID === "opencode-go" ? "opencode" : providerID,
          settings: providerID === "fixture-proxy" ? { baseURL: proxied } : {},
        },
      }),
    },
    model: {
      list: async () => ({
        data: [
          {
            providerID: "fixture-proxy",
            id: "codex/example",
            settings: { baseURL: proxied },
            variants: [{ id: "direct", settings: { baseURL: direct } }, { id: "inherit" }],
          },
          { providerID: "fixture-proxy", id: "codex/retry", settings: { baseURL: proxied }, variants: [] },
          { providerID: "fixture-proxy", id: "claude-sonnet", settings: { baseURL: proxied }, variants: [] },
          { providerID: "fixture-proxy", id: "codex/direct", settings: { baseURL: direct }, variants: [] },
          { providerID: "unrelated", id: "codex/example", settings: { baseURL: direct }, variants: [] },
          { providerID: "unrelated", id: "codex/proxied", settings: { baseURL: proxied }, variants: [] },
          { providerID: "openai", id: "gpt-5.3", variants: [] },
          { providerID: "opencode", id: "gpt-6-luna", variants: [] },
          { providerID: "opencode-go", id: "kimi-k3", variants: [] },
        ],
      }),
    },
    rpc: {
      async register(spec: typeof QuotaRpc, handlers: { selected: Handler; listResets: ListResets; redeemReset: RedeemReset }) {
        registered.spec = spec
        registered.selected = handlers.selected
        registered.listResets = handlers.listResets
        registered.redeemReset = handlers.redeemReset
        return { dispose() {} }
      },
    },
  } as unknown as Parameters<typeof server.setup>[0]
  const close = await server.setup(context)
  return {
    redemptions,
    async call(selection: Selection, signal: AbortSignal): Promise<SelectedQuota> {
      assert.ok(registered.spec && registered.selected, "the server must register a typed selected-quota method")
      const input = await registered.spec.methods.selected.input["~standard"].validate(selection)
      if ("issues" in input) throw new Error("the selected model does not match the RPC schema")
      const reply = await registered.selected(input.value, { signal })
      const validated = await registered.spec.methods.selected.output["~standard"].validate(reply)
      if ("issues" in validated) throw new Error("the selected-quota response does not match the RPC schema")
      assert.doesNotMatch(JSON.stringify(validated.value), /fixture-management-key|fixture-oauth-token|authIndex/)
      return JSON.parse(JSON.stringify(validated.value))
    },
    async listResets(input: { source: ResetSource }, signal: AbortSignal) {
      assert.ok(registered.spec && registered.listResets)
      const reply = await registered.listResets(input, { signal })
      const validated = await registered.spec.methods.listResets.output["~standard"].validate(reply)
      if ("issues" in validated) throw new Error("the reset list does not match the RPC schema")
      assert.doesNotMatch(JSON.stringify(validated.value), /fixture-management-key|fixture-codex-index|fixture-credit/)
      return validated.value
    },
    async redeemReset(input: { ticket: string }, signal: AbortSignal) {
      assert.ok(registered.redeemReset)
      return registered.redeemReset(input, { signal })
    },
    async close() {
      await close?.()
      await proxy.stop(true)
    },
  }
}

async function readBundle(): Promise<Plugin.Definition<{}, {}>> {
  const file = import.meta.resolve("opencode-v2-cliproxy-quota/gui-experimental")
  const code = await Bun.file(new URL(file)).text()
  const modules = new Map<string, object>([
    ["@opencode/plugin/gui", hostGui],
    ["@opencode/plugin/rpc", hostRpc],
    ["effect", effect],
    ["solid-js", solid],
  ])
  const module: { exports: { default?: Plugin.Definition<{}, {}> } } = { exports: {} }
  // Desktop supplies its shared modules when evaluating the bundle's CommonJS wrapper.
  new Function("require", "module", "exports", code)((name: string) => {
    const dependency = modules.get(name)
    assert.ok(dependency, `the window does not provide ${name}`)
    return dependency
  }, module, module.exports)
  assert.ok(module.exports.default)
  return module.exports.default
}
