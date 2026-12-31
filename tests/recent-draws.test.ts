import { expect, test } from "bun:test"

import { collectRecentEvents, recentDraws } from "../src/edition/recent-draws"

const settlement = (signature: string, slot: number) => ({
  kind: "settle",
  ok: true,
  signature,
  slot,
  blockTime: null,
  serials: [1],
})
const request = (signature: string, slot: number) => ({
  ...settlement(signature, slot),
  kind: "request",
  serials: [],
})

test("recent pulls use the earliest unfinished request and exclude its very slot", () => {
  const events = [
    settlement("newest", 13),
    request("pending-later", 12),
    settlement("between", 11),
    settlement("same-slot", 10),
    request("pending-earlier", 10),
    settlement("delivered-unseen", 9),
    request("known-result", 8),
    settlement("older", 7),
  ]
  expect(
    recentDraws(
      collectRecentEvents(events),
      [],
      [
        { request: "pending-later" },
        { request: "pending-earlier" },
        { request: "known-result", result: "delivered-unseen" },
      ],
    ).visible.map(({ signature }) => signature),
  ).toEqual(["older"])
})

test("only pulls proven earlier than the request carry over while awaiting the result", () => {
  const events = [settlement("latest", 12), settlement("delivered-unseen", 11)]
  const alreadyVisible = [
    { signature: "older", serial: 2, blockTime: null, slot: 9 },
    { signature: "same-slot", serial: 3, blockTime: null, slot: 10 },
    { signature: "delivered-unseen", serial: 4, blockTime: null, slot: 11 },
  ]
  expect(
    recentDraws(collectRecentEvents(events), alreadyVisible, [{ request: "off-page" }]).visible,
  ).toEqual([])
  expect(
    recentDraws(collectRecentEvents(events), alreadyVisible, [{ request: "off-page", slot: 10 }])
      .visible,
  ).toEqual([alreadyVisible[0]])
  expect(
    recentDraws(collectRecentEvents(events), alreadyVisible, [
      { request: "off-page", result: "delivered-unseen" },
    ]).visible.map(({ signature }) => signature),
  ).toEqual(["latest"])
  expect(
    recentDraws(collectRecentEvents(events), alreadyVisible, []).visible.map(
      ({ signature }) => signature,
    ),
  ).toEqual(["latest", "delivered-unseen"])
})

test("a pull that leaves the latest eight can finish moving through the ticker", () => {
  const events = Array.from({ length: 10 }, (_, i) => settlement(`pull-${i}`, 20 - i))
  const { visible, canShow } = recentDraws(
    collectRecentEvents(events),
    [],
    [{ request: "known", result: "pull-0" }],
  )
  expect(visible.map(({ signature }) => signature)).not.toContain("pull-9")
  expect(canShow(events[9])).toBe(true)
  expect(canShow(events[0])).toBe(false)
})

// If later index data cannot prove an old card preceded the request, the reader cannot open that card.
test("current history determines whether a queued pull can still be shown", () => {
  const shown = { signature: "queued", serial: 1, slot: 9, blockTime: null }
  const events = collectRecentEvents([settlement("queued", Number.NaN), request("waiting", 10)])
  const { visible, canShow } = recentDraws(events, [shown], [{ request: "waiting" }])
  expect(visible).toEqual([])
  expect(canShow(shown)).toBe(false)
})

test("older pages fill recent pulls without duplicates or still-withheld settlements", () => {
  const own = settlement("own", 22)
  const later = settlement("later", 21)
  const older = Array.from({ length: 8 }, (_, i) => settlement(`older-${i}`, 19 - i))
  const events = collectRecentEvents([own, later, older[0]])
  expect(recentDraws(events, [], [{ request: "waiting" }]).visible).toHaveLength(0)

  collectRecentEvents([older[0], request("waiting", 20), ...older.slice(1)], events)
  const { visible, canShow } = recentDraws(events, [], [{ request: "waiting" }])
  expect(visible.map(({ signature }) => signature)).toEqual(older.map(({ signature }) => signature))
  expect(canShow(own)).toBe(false)
  expect(canShow(later)).toBe(false)
})
