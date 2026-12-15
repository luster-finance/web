import { expect, spyOn, test } from "bun:test"

import { designRequest } from "../scripts/design-review/worker"

const asset = (serial: number) => new Request(`https://example.test/api/v3/assets/${serial}`)

test("ordinary PR previews return fixture data for the unavailable and slow design-review coins", async () => {
  const timing = spyOn(globalThis, "setTimeout")
  try {
    const unavailable = await designRequest(asset(58), { includeActivityScenarios: false })
    expect(unavailable?.status).toBe(200)
    expect(await unavailable?.json()).toMatchObject({ asset: { serial: 58, minted: true } })
    const slow = await designRequest(asset(59), { includeActivityScenarios: false })
    expect(slow?.status).toBe(200)
    expect(await slow?.json()).toMatchObject({ asset: { serial: 59, minted: true } })
    expect(timing).not.toHaveBeenCalled()
  } finally {
    timing.mockRestore()
  }
}, 10_000)

test("design review keeps the unavailable and delayed activity scenarios", async () => {
  const immediate = new Proxy(globalThis.setTimeout, {
    apply(target, receiver, [callback, , ...args]) {
      return Reflect.apply(target, receiver, [callback, 0, ...args])
    },
  })
  const timing = spyOn(globalThis, "setTimeout").mockImplementation(immediate)
  try {
    expect((await designRequest(asset(58)))?.status).toBe(503)
    expect((await designRequest(asset(59)))?.status).toBe(200)
    expect(timing.mock.calls.map((call) => call[1])).toEqual([8_000])
  } finally {
    timing.mockRestore()
  }
})
