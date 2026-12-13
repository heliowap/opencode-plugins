import { management, upstreamBody, type Settings } from "./client.ts"
import { NATIVE_SOURCES, probeTargets, type ApiCall, type NativeCredential } from "./quota.ts"
import type { ResetList, ResetOutcome, ResetSource } from "./rpc.ts"

const CODEX_RESETS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits"
const OFFER_TTL_MS = 5 * 60_000

type Redemption = { readonly redeem_request_id: string; readonly credit_id: string }
type ResetRequest = (redemption: Redemption | undefined, signal: AbortSignal) => Promise<unknown>
type ResetAccount = { readonly label: string; readonly request: ResetRequest }
type NativeAccount = { readonly id: string; readonly label: string; readonly credential: NativeCredential }

type Grant = {
  readonly creditID: string
  readonly expiresAt: number
  readonly request: ResetRequest
  pending?: Promise<ResetOutcome> | undefined
}

export function createResetOffers(settings: Settings, loadNative: () => Promise<NativeAccount | undefined>) {
  const grants = new Map<string, Grant>()

  const proxyTargets = async (signal: AbortSignal) => {
    if (!settings.managementKey) return undefined
    const result = await management(settings, "/v8/management/credentials", undefined, Date.now(), signal)
    if (!result.ok || !record(result.body) || !Array.isArray(result.body.files)) return undefined
    return probeTargets(result.body).filter((target) => target.provider === "codex")
  }

  const proxyAccounts = async (signal: AbortSignal): Promise<ResetAccount[] | undefined> =>
    (await proxyTargets(signal))?.map((target) => ({
      label: target.label,
      async request(redemption, signal) {
        const current = redemption ? (await proxyTargets(signal))?.find((candidate) =>
          candidate.authIndex === target.authIndex &&
          candidate.call.header["Chatgpt-Account-Id"] === target.call.header["Chatgpt-Account-Id"]
        ) : target
        if (!current) return undefined
        const call = resetCall(current.call, redemption)
        const result = await management(settings, "/v8/management/requests/api-call", {
          ...call, auth_index: current.authIndex,
        }, Date.now(), signal)
        if (result.ok) return upstreamBody(result.body)
      },
    }))

  const nativeAccess = async () => {
    const account = await loadNative()
    const plan = account && NATIVE_SOURCES.openai.plan(account.credential)
    if (account && plan?.kind === "call") return { id: account.id, label: account.label, plan }
  }

  const nativeAccounts = async (): Promise<ResetAccount[] | undefined> => {
    const entry = await nativeAccess()
    if (!entry) return undefined
    const id = entry.id
    const accountID = entry.plan.call.header["Chatgpt-Account-Id"]
    return [{
      label: entry.label,
      async request(redemption, signal) {
        const current = await nativeAccess()
        if (!current || current.id !== id || current.plan.call.header["Chatgpt-Account-Id"] !== accountID) return undefined
        const call = resetCall(current.plan.call, redemption)
        const response = await fetch(call.url, {
          method: call.method,
          headers: { ...call.header, Authorization: `Bearer ${current.plan.token}` },
          body: call.data,
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        }).catch(() => undefined)
        if (response?.ok) return response.json().catch(() => undefined)
      },
    }]
  }

  return {
    async list(source: ResetSource, signal: AbortSignal): Promise<ResetList> {
      const accounts = source === "proxy" ? await proxyAccounts(signal) : await nativeAccounts()
      if (!accounts) return { offers: [], incomplete: true }
      const results = await Promise.all(accounts.map(async (account) => ({
        account, body: await account.request(undefined, signal),
      })))
      signal.throwIfAborted()
      const now = Date.now()
      for (const [ticket, grant] of grants) if (grant.expiresAt <= now) grants.delete(ticket)
      const offers: ResetList["offers"][number][] = []
      let incomplete = false
      for (const { account, body } of results) {
        if (!record(body) || !Array.isArray(body.credits)) {
          incomplete = true
          continue
        }
        for (const credit of body.credits) {
          if (!record(credit) || credit.status !== "available" || typeof credit.id !== "string" || !credit.id) continue
          const expiresAt = typeof credit.expires_at === "string" ? Date.parse(credit.expires_at) : undefined
          if (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= now)) continue
          const ticket = crypto.randomUUID()
          grants.set(ticket, {
            creditID: credit.id,
            expiresAt: Math.min(now + OFFER_TTL_MS, expiresAt ?? Infinity),
            request: account.request,
          })
          offers.push({
            ticket,
            account: account.label,
            title: typeof credit.title === "string" && credit.title ? credit.title : "Usage limit reset",
            ...(typeof credit.description === "string" && { description: credit.description }),
            ...(expiresAt !== undefined && { expiresAt }),
          })
        }
      }
      return { offers, incomplete }
    },
    async redeem(ticket: string, signal: AbortSignal): Promise<ResetOutcome> {
      const grant = grants.get(ticket)
      if (!grant || grant.expiresAt <= Date.now()) {
        grants.delete(ticket)
        return "unavailable"
      }
      // The ticket binds the displayed account and credit, and is also the upstream idempotency key.
      grant.pending ??= Promise.try(() => grant.request({ redeem_request_id: ticket, credit_id: grant.creditID }, signal))
        .then(outcome, () => "unavailable" as const)
        .then((result) => {
          if (result === "unavailable") grant.pending = undefined
          if (result !== "unavailable") grants.delete(ticket)
          return result
        })
      return grant.pending
    },
  }
}

function resetCall(call: Omit<ApiCall, "auth_index">, redemption?: Redemption): Omit<ApiCall, "auth_index"> {
  if (!redemption) return { ...call, url: CODEX_RESETS_URL }
  return { ...call, url: `${CODEX_RESETS_URL}/consume`, method: "POST", data: JSON.stringify(redemption) }
}

function outcome(body: unknown): ResetOutcome {
  const code = record(body) ? body.code : undefined
  if (code === "reset" || code === "already_redeemed" || code === "nothing_to_reset" || code === "no_credit") return code
  return "unavailable"
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
