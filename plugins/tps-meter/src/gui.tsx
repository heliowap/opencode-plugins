import { Plugin, Slot, type ServerRef } from "@opencode/plugin/gui"
import { createMemo, createRenderEffect, createSignal, mapArray, onCleanup, Show } from "solid-js"
import { label, METER_EVENTS, reading, record, type Meter } from "./meter.ts"

const TICK_MS = 250

export default Plugin.define({
  setup(ctx) {
    const sessions = createMemo(() => {
      const bySource = new Map<ServerRef["data"], Set<string>>()
      const open = ctx.sessions.list()
      // The routed preview is not in the host's list of open tabs.
      const routed = ctx.sessions.current()
      for (const { id, server } of routed ? [...open, routed] : open) {
        if (!server.connected) continue
        const data = server.data
        const ids = bySource.get(data) ?? new Set<string>()
        ids.add(id)
        bySource.set(data, ids)
      }
      return bySource
    })

    // Key by the connected data source: the host replaces it when a server's controller changes.
    const sources = createMemo(
      mapArray(
        () => Array.from(sessions().keys()),
        (data) => {
          const [meter, setMeter] = createSignal<Meter>({})
          const stops = METER_EVENTS.map((type) =>
            data.on(type, (event) => {
              if (!sessions().get(data)?.has(event.data.sessionID)) return
              setMeter((current) => record(current, event, Date.now()))
            }),
          )
          onCleanup(() => stops.forEach((stop) => stop()))
          createRenderEffect(() => {
            const ids = sessions().get(data)
            setMeter((current) => Object.fromEntries(Object.entries(current).filter(([id]) => ids?.has(id))))
          })
          return { data, meter }
        },
      ),
    )

    ctx.add(Slot, {
      at: "session.header",
      render(input) {
        const source = createMemo(() => {
          if (!input.active || input.compact) return
          const { id, server } = input.session
          const data = server.data
          if (!sessions().get(data)?.has(id)) return
          return sources().find((item) => item.data === data)
        })

        const [tick, setTick] = createSignal(0)
        createRenderEffect(() => {
          if (!source()) return
          const timer = setInterval(() => setTick((count) => count + 1), TICK_MS)
          onCleanup(() => clearInterval(timer))
        })

        const current = createMemo(() => {
          const meter = source()?.meter()
          if (!meter) return
          tick()
          const value = reading(meter, input.session.id, Date.now())
          return value && label(value)
        })

        return (
          <Show when={current()}>
            {(text) => (
              <span
                dir="ltr"
                style={{
                  color: "var(--v2-text-text-muted)",
                  "font-size": "13px",
                  "line-height": "var(--line-height-compact)",
                  "font-variant-numeric": "tabular-nums",
                  "white-space": "nowrap",
                }}
              >
                {text()}
              </span>
            )}
          </Show>
        )
      },
    })
  },
})
