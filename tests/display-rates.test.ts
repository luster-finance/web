import { expect, spyOn, test } from "bun:test"

import { displayRates, referenceSnapshot } from "../worker/display-rates"
const now = Date.parse("2026-12-10T10:00Z")
const rows = Object.entries({ USD: 1.088, JPY: 175.38, CNY: 7.2617, KRW: 1435.52 }).map(
  ([quote, rate]) => ({ date: "2026-12-09", base: "EUR", quote, rate }),
)
test("display accepts one complete ECB observation and rejects ambiguous or expired rates", () => {
  expect(referenceSnapshot(rows, now)?.rates).toEqual({
    EUR: 1,
    USD: 1.088,
    JPY: 175.38,
    CNY: 7.2617,
    KRW: 1435.52,
  })
  for (const bad of [
    null,
    {},
    rows.slice(1),
    [...rows.slice(1), rows[1]],
    ...[
      { date: "2026-12-08" },
      { base: "USD" },
      { rate: 0 },
      { rate: Infinity },
      { rate: "1" },
    ].map((change) => [{ ...rows[0], ...change }, ...rows.slice(1)]),
  ])
    expect(referenceSnapshot(bad, now)).toBeNull()
  for (const date of ["2026-12-11", "2026-12-01", "2026-11-31", "invalid"])
    expect(
      referenceSnapshot(
        rows.map((row) => ({ ...row, date })),
        now,
      ),
    ).toBeNull()
})

test("a failed refresh cannot serve a cached publication that expired during the request", async () => {
  const expiry = Date.parse("2026-12-16T00:00Z")
  const clock = spyOn(Date, "now").mockReturnValue(expiry - 3_601_000)
  const upstream = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(rows))
  try {
    expect(await displayRates()).toEqual(referenceSnapshot(rows, Date.now()))
    clock.mockReturnValue(expiry - 1)
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }))
    const refreshing = displayRates()
    clock.mockReturnValue(expiry)
    expect(await refreshing).toBeNull()
  } finally {
    upstream.mockRestore()
    clock.mockRestore()
  }
})
