import { expect, test } from "bun:test"
import { startFixture } from "../host/harness/fixture.ts"

test("a held rate limit waits for release while the fixture serves another provider", async () => {
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const fixture = startFixture(({ provider }) => {
    if (provider === "second") return { text: "ok" }
    arrived.resolve()
    return { status: 429, error: "rate limited", waitFor: release.promise }
  })
  const send = (provider: string) =>
    fetch(fixture.baseURL(provider) + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "fixture", messages: [], tools: [{ function: { name: "shell" } }] }),
    })
  try {
    const early = send("first")
    await arrived.promise
    const firstResponse = await Promise.race([early, send("second")])
    expect(firstResponse.status).toBe(200)
    release.resolve()
    expect((await early).status).toBe(429)
  } finally {
    release.resolve()
    fixture.stop()
  }
})
