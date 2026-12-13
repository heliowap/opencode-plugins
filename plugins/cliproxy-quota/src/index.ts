import { Plugin } from "@opencode/plugin"
import { fetchAccounts, resolveSettings, type ProbeMemory } from "./client.ts"
import { fetchNativeAccounts } from "./native.ts"
import { CHATGPT_USAGE_HINT, NATIVE_SOURCES, providerForModel, quotaSource, quotaView, type Account, type NativeID, type QuotaResult } from "./quota.ts"
import { createResetOffers } from "./resets.ts"
import { QuotaRpc, type DesktopQuota } from "./rpc.ts"

export default Plugin.define({
  id: "cliproxy.quota.server",
  async setup(context) {
    // Location-specific plugin options cannot choose where the server sends its management key.
    const settings = resolveSettings({ ...context.options, baseURL: undefined, managementKey: undefined }, process.env)
    const memory: ProbeMemory = new Map()
    let proxyAccounts: readonly Account[] = []

    const active = async (integration: NativeID) => {
      const connection = await context.integration.connection.active(integration).catch(() => undefined)
      if (connection?.type !== "credential" || connection.method !== NATIVE_SOURCES[integration].method) return undefined
      const credential = await context.integration.connection.resolve(connection).catch(() => undefined)
      return { connection, credential }
    }

    const resets = createResetOffers(settings, async () => {
      const account = await active("openai")
      if (account?.credential) return { id: account.connection.id, label: account.connection.label, credential: account.credential }
    })

    const native = async (integration: NativeID, signal: AbortSignal): Promise<QuotaResult> => {
      const source = NATIVE_SOURCES[integration]
      const account = await active(integration)
      if (!account) return { ok: true, accounts: [] }
      if (!account.credential) return { ok: false, error: `Unable to resolve the ${source.name} connection` }
      return fetchNativeAccounts(integration, source, account.connection, account.credential, Date.now(), undefined, signal)
    }

    const registration = await context.rpc.register(QuotaRpc, {
      native: async (_input, call) => {
        const entries = await Promise.all(
          (Object.keys(NATIVE_SOURCES) as NativeID[]).map(async (integration) =>
            [integration, await native(integration, call.signal)] as const,
          ),
        )
        return Object.fromEntries(entries)
      },
      listResets: ({ source }, call) => resets.list(source, call.signal),
      redeemReset: async ({ ticket }, call) => ({ outcome: await resets.redeem(ticket, call.signal) }),
      selected: async (input, call) => {
        const intervalMs = settings.intervalMs
        const { data: models } = await context.model.list(undefined, { signal: call.signal })
        const model = models.find((entry) => entry.providerID === input.providerID && entry.id === input.modelID)
        if (!model) return { intervalMs }

        const variantID = input.variant === "default" ? undefined : input.variant
        const variant = model.variants.find((entry) => entry.id === variantID)
        if (variantID !== undefined && !variant) return { intervalMs }

        // The catalog already merges provider and model settings; the runtime then overlays the selected variant.
        const variantURL: unknown = variant?.settings?.baseURL
        const baseURL: unknown = variantURL !== undefined ? variantURL : model.settings?.baseURL
        const source = quotaSource({ id: model.providerID, settings: { baseURL } }, settings)
        if (!source || (source === "proxy" && !providerForModel(input.modelID, settings.modelProviders))) return { intervalMs }
        if (source === "opencode-go") {
          const { data: provider } = await context.provider.get({ providerID: input.providerID }, { signal: call.signal })
          if (provider.integrationID === "opencode") return { intervalMs, consoleGo: true as const }
          if (provider.integrationID && provider.integrationID !== "opencode-go") return { intervalMs }
        }

        const result = source === "proxy"
          ? await fetchAccounts(settings, Date.now(), memory)
          : await native(source, call.signal)
        call.signal.throwIfAborted()
        if (source === "proxy" && result.ok) proxyAccounts = result.accounts
        const view = quotaView(
          source,
          input.modelID,
          { accounts: proxyAccounts, error: undefined },
          source === "proxy" ? {} : { [source]: result },
          settings.modelProviders,
        )
        if (!view.provider) return { intervalMs }

        const manualResets: DesktopQuota["manualResets"] = source === "openai" ? "openai"
          : source === "proxy" && view.provider === "codex" ? "proxy"
          : source === "proxy" && view.provider === "claude" ? "claude"
          : undefined
        const notice: DesktopQuota["notice"] = result.ok ? undefined
          : source === "proxy" && !settings.managementKey ? "missing-key"
          : source === "openai" && result.error === CHATGPT_USAGE_HINT ? "chatgpt-usage"
          : "unavailable"
        return {
          intervalMs,
          quota: {
            source,
            windows: view.windows,
            accounts: view.accounts.map((account) => ({ label: account.label, windows: account.windows })),
            ...(notice && { notice }),
            ...(manualResets && { manualResets }),
          },
        }
      },
    })
    return () => registration.dispose()
  },
})
