import { afterAll, beforeAll, expect, test } from "bun:test"
import * as gui from "@opencode/plugin/gui"
import { Window } from "happy-dom"
import * as solid from "solid-js"
import * as web from "solid-js/web"
import type { MeterEvent } from "../src/meter.ts"

const browser = new Window()
const modules = new Map<string, object>([
  ["@opencode/plugin/gui", gui],
  ["solid-js", solid],
  ["solid-js/web", web],
])

beforeAll(() => {
  Object.defineProperty(globalThis, "document", { configurable: true, value: browser.document })
})

afterAll(async () => {
  Reflect.deleteProperty(globalThis, "document")
  await browser.close()
})

function source(id: string) {
  const listeners = new Map<MeterEvent["type"], Set<(event: MeterEvent) => void>>()
  const data = {
    on(type: MeterEvent["type"], handler: (event: MeterEvent) => void) {
      const callbacks = listeners.get(type) ?? new Set()
      callbacks.add(handler)
      listeners.set(type, callbacks)
      return () => callbacks.delete(handler)
    },
  }
  const [currentData, setData] = solid.createSignal(data)
  const [connected, setConnected] = solid.createSignal(true)
  return {
    data,
    setData,
    setConnected,
    ref: {
      id,
      get data() {
        return currentData()
      },
      get connected() {
        return connected()
      },
    },
    listenerCount(type: MeterEvent["type"]) {
      return listeners.get(type)?.size ?? 0
    },
    emit(event: MeterEvent) {
      listeners.get(event.type)?.forEach((handler) => handler(event))
    },
  }
}

function session(server: ReturnType<typeof source>, id: string) {
  return { id, key: `${server.ref.id}\n${id}`, server: server.ref }
}

function complete(server: ReturnType<typeof source>, sessionID: string) {
  server.emit({ type: "session.step.started", data: { sessionID, started: 1000 } })
  server.emit({ type: "session.step.streamed", created: 3000, data: { sessionID } })
  server.emit({ type: "session.step.ended", data: { sessionID, tokens: { output: 50, reasoning: 10 } } })
}

async function openWindow(routed: ReturnType<typeof session>, open = [routed]) {
  const entry = Bun.resolveSync("opencode-v2-tps-meter/gui-experimental", import.meta.dir)
  const exports: { default?: gui.Plugin.Definition } = {}
  const timers = new Set<() => void>()
  let time = 0
  const require = (name: string) => {
    const shared = modules.get(name)
    if (!shared) throw new Error(`Unexpected Desktop module: ${name}`)
    return shared
  }
  new Function("require", "exports", "Date", "setInterval", "clearInterval", await Bun.file(entry).text())(
    require,
    exports,
    { now: () => time },
    (tick: () => void) => {
      timers.add(tick)
      return tick
    },
    (tick: () => void) => timers.delete(tick),
  )
  const setup = exports.default?.setup
  if (!setup) throw new Error("GUI export has no window setup")

  const container = document.createElement("div")
  const [sessions, setSessions] = solid.createSignal(open)
  const [current, setCurrent] = solid.createSignal(routed)
  const [active, setActive] = solid.createSignal(true)
  const [compact, setCompact] = solid.createSignal(false)
  const stop = web.render(() => {
    let header: Extract<gui.Slot, { at: "session.header" }> | undefined
    const cleanup = setup({
      sessions: { list: sessions, current },
      add(registry: typeof gui.Slot, item: gui.Slot) {
        expect(registry).toBe(gui.Slot)
        if (item.at === "session.header") header = item
      },
    } as unknown as Parameters<typeof setup>[0])
    solid.onCleanup(() => void cleanup?.())
    if (!header) throw new Error("GUI export did not contribute to the session header")

    return header.render({
      get session() {
        return current()
      },
      get active() {
        return active()
      },
      get compact() {
        return compact()
      },
    } as unknown as gui.SlotMap["session.header"])
  }, container)

  return {
    container,
    setCurrent,
    setSessions,
    setActive,
    setCompact,
    timers,
    tick(at: number) {
      time = at
      timers.forEach((refresh) => refresh())
    },
    [Symbol.dispose]: stop,
  }
}

test("the header shows exact tok/s only for the session and server that streamed it", async () => {
  const remote = source("https://remote.example")
  const sidecar = source("sidecar")
  const remoteSession = session(remote, "ses_shared")
  const sidecarSession = session(sidecar, "ses_shared")
  const otherSession = session(remote, "ses_other")
  using window = await openWindow(remoteSession, [remoteSession, sidecarSession, otherSession])

  expect(window.container.textContent).toBe("")
  complete(remote, "ses_shared")
  expect(window.container.textContent).toBe("30.0 tok/s")
  window.setCurrent(sidecarSession)
  expect(window.container.textContent).toBe("")
  window.setCurrent(otherSession)
  expect(window.container.textContent).toBe("")
  window.setCurrent(remoteSession)
  expect(window.container.textContent).toBe("30.0 tok/s")
})

test("the header ticks between deltas and yields when compact or inactive", async () => {
  const remote = source("https://remote.example")
  const current = session(remote, "ses_live")
  using window = await openWindow(current)

  remote.emit({ type: "session.step.started", data: { sessionID: "ses_live", started: 100 } })
  window.tick(1500)
  remote.emit({ type: "session.reasoning.delta", data: { sessionID: "ses_live", delta: "a".repeat(40) } })
  window.tick(1999)
  expect(window.container.textContent).toBe("")
  window.tick(2000)
  expect(window.container.textContent).toBe("~20 tok/s")

  window.setCompact(true)
  expect(window.container.textContent).toBe("")
  expect(window.timers.size).toBe(0)
  window.setActive(false)
  window.setCompact(false)
  remote.emit({ type: "session.step.streamed", created: 1100, data: { sessionID: "ses_live" } })
  remote.emit({
    type: "session.step.ended",
    data: { sessionID: "ses_live", tokens: { output: 50, reasoning: 10 } },
  })
  expect(window.container.textContent).toBe("")
  window.setActive(true)
  expect(window.container.textContent).toBe("60.0 tok/s")
})

test("closing and reopening a tab clears its reading; disabling releases its source and clock", async () => {
  const remote = source("https://remote.example")
  const first = session(remote, "ses_first")
  const second = session(remote, "ses_second")
  const window = await openWindow(first, [first, second])

  try {
    expect(remote.listenerCount("session.step.ended")).toBe(1)
    expect(window.timers.size).toBe(1)
    complete(remote, "ses_first")
    expect(window.container.textContent).toBe("30.0 tok/s")

    window.setCurrent(second)
    window.setSessions([second])
    complete(remote, "ses_first")
    window.setSessions([first, second])
    window.setCurrent(first)
    expect(window.container.textContent).toBe("")
    expect(remote.listenerCount("session.step.ended")).toBe(1)
  } finally {
    window[Symbol.dispose]()
  }

  expect(remote.listenerCount("session.step.ended")).toBe(0)
  expect(window.timers.size).toBe(0)
})

test("the header follows a remote server's replacement event source", async () => {
  const remote = source("https://remote.example")
  const replacement = source("https://remote.example")
  const current = session(remote, "ses_remote")
  using window = await openWindow(current)

  complete(remote, "ses_remote")
  expect(window.container.textContent).toBe("30.0 tok/s")
  remote.setConnected(false)
  expect(window.container.textContent).toBe("")
  expect(remote.listenerCount("session.step.ended")).toBe(0)

  remote.setData(replacement.data)
  remote.setConnected(true)
  complete(remote, "ses_remote")
  expect(window.container.textContent).toBe("")
  complete(replacement, "ses_remote")
  expect(window.container.textContent).toBe("30.0 tok/s")
})

test("the header also measures a routed preview that is not listed as an open tab", async () => {
  const remote = source("https://remote.example")
  const preview = session(remote, "ses_preview")
  const pinned = session(remote, "ses_pinned")
  using window = await openWindow(preview, [pinned])

  complete(remote, "ses_preview")
  expect(window.container.textContent).toBe("30.0 tok/s")
  window.setCurrent(pinned)
  expect(window.container.textContent).toBe("")
})
