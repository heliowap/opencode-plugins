import { ComposerPill, createKeyed, createLatest, Plugin, type ComposerPillRow, type ComposerPillTone } from "@opencode/plugin/gui"
import { createMemo, createSignal, onCleanup } from "solid-js"
import { CHATGPT_USAGE_URL, DEFAULT_INTERVAL_MS, consoleGoWindows, footerText, formatReset, level } from "./quota.ts"
import { QuotaRpc, type DesktopQuota, type ResetSource, type SelectedQuota } from "./rpc.ts"

const CLAUDE_USAGE_URL = "https://claude.ai/settings/usage"

export default Plugin.define({
  i18n: {
    en: {
      title: "Quota",
      "source.proxy": "CLIProxyAPI quota",
      "source.openai": "OpenAI quota",
      "source.opencode-go": "OpenCode Go quota",
      refresh: "Refresh quota",
      checking: "Checking…",
      unavailable: "Quota unavailable",
      empty: "No quota data",
      noData: "No quota data for this model",
      serverError: "Couldn’t read quota from this server",
      "notice.missing-key": "Set CLIPROXY_MANAGEMENT_KEY on the server",
      "notice.unavailable": "Quota check failed",
      stale: "Showing last checked quota",
      chatgpt: "ChatGPT usage",
      chatgptSettings: "Open ChatGPT usage settings",
      claudeSettings: "Open Claude usage settings",
      codexResets: "Codex limit resets",
      "reset.list": "Available Codex resets",
      "reset.partial": "Available Codex resets (some accounts couldn’t be checked)",
      "reset.empty": "No Codex resets available",
      "reset.listFailed": "Couldn’t load Codex resets",
      "reset.confirm": "Use this reset?",
      "reset.use": "Use reset",
      "reset.cost": "This uses one saved reset.",
      "reset.expires": "Expires",
      "reset.reset": "Usage reset applied",
      "reset.already_redeemed": "Usage reset already applied",
      "reset.nothing_to_reset": "Usage does not need a reset",
      "reset.no_credit": "This reset is no longer available",
      "reset.unavailable": "Couldn’t confirm the reset",
      "reset.checkAgain": "Check the reset list before trying again.",
    },
  },
  setup(ctx) {
    const [revision, revise] = createSignal(0)
    const [credential, changeCredential] = createSignal(0)
    const [resetBusy, setResetBusy] = createSignal(false)
    const model = createMemo(() => ctx.screen.current()?.composer.model(), undefined, {
      equals: (a, b) => a?.providerID === b?.providerID && a?.modelID === b?.modelID && a?.variant === b?.variant,
    })
    const selection = createMemo(() => {
      // Changing the active credential invalidates the last result for the same model.
      credential()
      const session = ctx.sessions.current()
      const location = session?.location
      const current = model()
      if (!session || !location || !current) return undefined
      return {
        session,
        location,
        model: current,
        key: Symbol(),
      }
    })

    const request = createLatest(
      () => {
        const current = selection()
        return current && { selection: current, revision: revision() }
      },
      async ({ selection }, signal) => {
        const result = await Promise.try(async (): Promise<SelectedQuota> => {
          const location = selection.location
          const abort = AbortSignal.any([signal, ctx.signal, AbortSignal.timeout(25_000)])
          const reply = await selection.session.server.client.rpc(QuotaRpc).selected(selection.model, { location, signal: abort })
            .catch((error: unknown): SelectedQuota => {
              if (typeof error === "object" && error !== null && "type" in error &&
                (error.type === "rpc.unavailable" || error.type === "rpc.method_not_found")) {
                return { intervalMs: DEFAULT_INTERVAL_MS }
              }
              throw error
            })
          if (!reply.consoleGo) return reply

          abort.throwIfAborted()
          const { data: usage } = await selection.session.server.client.experimental.usage.limits({ location }, { signal: abort })
          const intervalMs = reply.intervalMs
          if (!usage?.go) return { intervalMs }

          const windows = consoleGoWindows(usage.go, Date.now())
          return {
            intervalMs,
            quota: {
              source: "opencode-go",
              windows,
              accounts: [{ label: usage.workspace.name ?? "OpenCode Console", windows }],
            },
          }
        }).catch(() => undefined)
        return { key: selection.key, result }
      },
    )
    const latest = () => {
      const current = request.latest
      return current && current.key === selection()?.key ? current : undefined
    }

    const refresh = () => revise((value) => value + 1)
    const useReset = async (current: NonNullable<ReturnType<typeof selection>>, source: ResetSource) => {
      if (resetBusy() || selection() !== current) return
      setResetBusy(true)
      const rpc = () => current.session.server.client.rpc(QuotaRpc)
      const options = () => ({
        location: current.location,
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(25_000)]),
      })
      try {
        const { offers, incomplete } = await rpc().listResets({ source }, options())
        if (selection() !== current) return
        if (offers.length === 0) {
          await ctx.dialogs.alert({ title: ctx.t(incomplete ? "reset.listFailed" : "reset.empty") })
          return
        }
        const offer = await ctx.dialogs.select({
          title: ctx.t(incomplete ? "reset.partial" : "reset.list"),
          options: offers.map((offer) => ({
            title: offer.title,
            group: offer.account,
            description: [
              offer.description,
              offer.expiresAt !== undefined && `${ctx.t("reset.expires")} ${new Date(offer.expiresAt).toLocaleString()}`,
            ].filter(Boolean).join(" · ") || undefined,
            value: offer,
          })),
        })
        if (!offer || selection() !== current) return
        const confirmed = await ctx.dialogs.confirm({
          title: ctx.t("reset.confirm"),
          description: `${offer.account} · ${offer.title}\n${ctx.t("reset.cost")}`,
          confirm: ctx.t("reset.use"),
          danger: true,
        })
        if (!confirmed || selection() !== current) return
        const { outcome } = await rpc().redeemReset({ ticket: offer.ticket }, options())
        if (selection() !== current) return
        if (outcome === "reset" || outcome === "already_redeemed") refresh()
        await ctx.dialogs.alert({
          title: ctx.t(`reset.${outcome}`),
          ...(outcome === "unavailable" && { description: ctx.t("reset.checkAgain") }),
        })
      } catch {
        if (selection() === current) {
          await ctx.dialogs.alert({ title: ctx.t("reset.unavailable"), description: ctx.t("reset.checkAgain") })
        }
      } finally {
        setResetBusy(false)
      }
    }

    createKeyed(
      () => selection() && (latest()?.result?.intervalMs ?? DEFAULT_INTERVAL_MS),
      (interval) => {
        const timer = setInterval(() => {
          if (!request.loading) refresh()
        }, interval)
        onCleanup(() => clearInterval(timer))
      },
    )
    createKeyed(
      () => ctx.sessions.current()?.server.data,
      (data) => {
        onCleanup(data.on("session.execution.succeeded", (event) => {
          if (selection()?.session.id === event.data.sessionID) refresh()
        }))
        onCleanup(data.on("credential.switched", (event) => {
          const provider = selection()?.model.providerID
          const integration = event.data.integrationID
          if (provider === integration || (provider === "opencode-go" && integration === "opencode"))
            changeCredential((value) => value + 1)
        }))
      },
    )

    ctx.add(ComposerPill, {
      id: "quota",
      show(input) {
        const current = selection()
        if (!current || current.session !== input.session) return undefined

        const last = latest()
        if (!last) return undefined

        const refreshRow: ComposerPillRow = {
          id: "refresh",
          icon: "refresh",
          label: ctx.t("refresh"),
          detail: request.loading ? ctx.t("checking") : undefined,
          run: () => {
            if (selection() === current) refresh()
          },
        }
        if (!last.result) {
          return {
            icon: "status",
            tone: "warning",
            label: ctx.t("unavailable"),
            title: ctx.t("title"),
            rows: [refreshRow, { id: "server-error", label: ctx.t("serverError") }],
          }
        }

        const quota = last.result.quota
        if (!quota) return undefined

        const title = ctx.t(`source.${quota.source}`)
        if (quota.notice === "chatgpt-usage") {
          return {
            icon: "status",
            label: ctx.t("chatgpt"),
            title,
            rows: [
              {
                id: "chatgpt-settings",
                icon: "arrow-up-right",
                label: ctx.t("chatgptSettings"),
                run: () => void ctx.system.openExternal(CHATGPT_USAGE_URL),
              },
              refreshRow,
            ],
          }
        }

        const summary = footerText(quota.windows)
        const label = summary || ctx.t(quota.notice ? "unavailable" : "empty")
        const rows = [refreshRow]
        const resetSource = quota.manualResets
        if (resetSource === "claude") {
          rows.push({
            id: "claude-resets",
            icon: "arrow-up-right",
            label: ctx.t("claudeSettings"),
            run: () => void ctx.system.openExternal(CLAUDE_USAGE_URL),
          })
        }
        if (resetSource === "proxy" || resetSource === "openai") {
          rows.push({
            id: "codex-resets",
            icon: "refresh",
            label: ctx.t("codexResets"),
            detail: resetBusy() ? ctx.t("checking") : undefined,
            run: () => useReset(current, resetSource),
          })
        }
        if (quota.notice) {
          rows.push({
            id: "notice",
            icon: "circle-exclamation",
            tone: "warning",
            label: ctx.t(`notice.${quota.notice}`),
            detail: summary ? ctx.t("stale") : undefined,
          })
        }
        if (!summary && !quota.notice) rows.push({ id: "empty", label: ctx.t("noData") })
        return {
          icon: "status",
          label,
          title: `${title} · ${label}`,
          tone: quota.notice ? "warning" : tone(Math.max(...quota.windows.map((window) => window.usedPercent))),
          rows: [...rows, ...accountRows(quota.accounts, Date.now())],
        }
      },
    })
  },
})

function accountRows(accounts: DesktopQuota["accounts"], now: number): ComposerPillRow[] {
  return accounts.flatMap((account, index) => {
    const id = `account.${index}`
    return [
      { id, label: account.label },
      ...account.windows.map((window): ComposerPillRow => {
        const reset = formatReset(window.resetAt, now)
        return {
          id: `${id}.${window.kind}`,
          label: footerText([window]),
          icon: "clock",
          tone: tone(window.usedPercent),
          detail: reset === "reset due" ? "Reset due" : reset ? `Resets ${reset}` : undefined,
        }
      }),
    ]
  })
}

function tone(usedPercent: number): ComposerPillTone | undefined {
  const current = level(usedPercent)
  if (current === "error") return "danger"
  return current === "warning" ? "warning" : undefined
}
