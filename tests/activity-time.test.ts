import { expect, spyOn, test } from "bun:test"

import { updateActivityTime } from "../src/i18n/browser"
import type { Locale } from "../src/i18n/preferences"

function activityTime(dateTime: string, now: string, zone: string, lang: Locale = "en") {
  const previousZone = process.env.TZ
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document")
  const textDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Text")
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse(now))
  const time = { dateTime, childNodes: [], textContent: "", title: "", setAttribute() {} }
  try {
    process.env.TZ = zone
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: { documentElement: { lang } },
    })
    Object.defineProperty(globalThis, "Text", { configurable: true, value: class {} })
    updateActivityTime(time as unknown as HTMLTimeElement)
    return time.textContent
  } finally {
    clock.mockRestore()
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor)
    else Reflect.deleteProperty(globalThis, "document")
    if (textDescriptor) Object.defineProperty(globalThis, "Text", textDescriptor)
    else Reflect.deleteProperty(globalThis, "Text")
  }
}

test("shows 69 hours ago as 3 calendar days ago across a month boundary", () => {
  expect(activityTime("2026-01-29T03:10:00Z", "2026-02-01T00:10:00Z", "UTC", "ja")).toBe("3 日前")
})

test.each([
  ["ja", "昨日", "一昨日", "3 日前"],
  ["en", "yesterday", "2 days ago", "3 days ago"],
  ["zh-CN", "昨天", "前天", "3天前"],
  ["ko", "어제", "그저께", "3일 전"],
] as const)("localizes calendar day labels in %s", (locale, yesterday, twoDays, threeDays) => {
  const now = "2026-02-01T00:10:00Z"
  expect(activityTime("2026-01-31T00:10:00Z", now, "UTC", locale)).toBe(yesterday)
  expect(activityTime("2026-01-30T23:50:00Z", now, "UTC", locale)).toBe(twoDays)
  expect(activityTime("2026-01-29T03:10:00Z", now, "UTC", locale)).toBe(threeDays)
})

test("keeps elapsed minutes and hours after local midnight until 24 hours", () => {
  const now = "2026-02-01T00:10:00Z"
  expect(activityTime("2026-01-31T23:55:00+09:00", "2026-02-01T00:10:00+09:00", "Asia/Tokyo")).toBe(
    "15 min. ago",
  )
  expect(activityTime("2026-01-31T22:10:00Z", now, "UTC")).toBe("2 hr. ago")
  expect(activityTime("2026-01-31T00:10:01Z", now, "UTC")).toBe("23 hr. ago")
})

test("uses the viewer's time zone for a date just after midnight", () => {
  const now = "2026-02-01T00:10:00Z"
  const then = "2026-01-30T23:50:00Z"
  expect(activityTime(then, now, "America/Los_Angeles")).toBe("yesterday")
  expect(activityTime(then, now, "UTC")).toBe("2 days ago")
})

test("counts both calendar days when the spring DST transition shortens a day", () => {
  expect(
    activityTime("2026-03-07T22:30:00-08:00", "2026-03-09T00:30:00-07:00", "America/Los_Angeles"),
  ).toBe("2 days ago")
})

test("uses today when the fall DST transition makes a local day longer than 24 hours", () => {
  expect(
    activityTime("2026-11-01T00:00:00-07:00", "2026-11-01T23:30:00-08:00", "America/Los_Angeles"),
  ).toBe("today")
})
