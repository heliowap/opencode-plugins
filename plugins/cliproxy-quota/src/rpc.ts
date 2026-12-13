import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

const RESULT = {
  anyOf: [
    {
      type: "object",
      properties: { ok: { const: true }, accounts: { type: "array", items: { type: "object" } } },
      required: ["ok", "accounts"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { ok: { const: false }, error: { type: "string" } },
      required: ["ok", "error"],
      additionalProperties: false,
    },
  ],
}

const Window = Schema.Struct({
  kind: Schema.Literals(["5h", "day", "week", "month", "fable"]),
  usedPercent: Schema.Number,
  resetAt: Schema.optional(Schema.Number),
})

const DesktopQuota = Schema.Struct({
  source: Schema.Literals(["proxy", "openai", "opencode-go"]),
  windows: Schema.Array(Window),
  accounts: Schema.Array(Schema.Struct({ label: Schema.String, windows: Schema.Array(Window) })),
  notice: Schema.optionalKey(Schema.Literals(["unavailable", "missing-key", "chatgpt-usage"])),
  manualResets: Schema.optionalKey(Schema.Literals(["proxy", "openai", "claude"])),
})

const ResetSource = Schema.Literals(["proxy", "openai"])
const ResetOffer = Schema.Struct({
  ticket: Schema.String,
  account: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.Number),
})
const ResetList = Schema.Struct({ offers: Schema.Array(ResetOffer), incomplete: Schema.Boolean })
const ResetOutcome = Schema.Literals(["reset", "already_redeemed", "nothing_to_reset", "no_credit", "unavailable"])

const Selection = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
  variant: Schema.optionalKey(Schema.String),
})
const SelectedQuota = Schema.Struct({
  intervalMs: Schema.Number,
  quota: Schema.optionalKey(DesktopQuota),
  consoleGo: Schema.optionalKey(Schema.Literal(true)),
})

export type DesktopQuota = typeof DesktopQuota.Type
export type SelectedQuota = typeof SelectedQuota.Type
export type Selection = typeof Selection.Type
export type ResetSource = typeof ResetSource.Type
export type ResetOffer = typeof ResetOffer.Type
export type ResetList = typeof ResetList.Type
export type ResetOutcome = typeof ResetOutcome.Type

export const QuotaRpc = Rpc.define({
  id: "cliproxy.quota",
  events: {},
  methods: {
    native: {
      input: { type: "object", additionalProperties: false },
      output: { type: "object", additionalProperties: RESULT },
    },
    selected: {
      input: Schema.toStandardSchemaV1(Selection),
      output: Schema.toStandardSchemaV1(SelectedQuota),
    },
    listResets: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ source: ResetSource })),
      output: Schema.toStandardSchemaV1(ResetList),
    },
    redeemReset: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ticket: Schema.String })),
      output: Schema.toStandardSchemaV1(Schema.Struct({ outcome: ResetOutcome })),
    },
  },
})
