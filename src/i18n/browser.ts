import { message } from "./messages"
import { fiat, type Preferences, type Rates, type Locale } from "./preferences"

export function display(): Preferences & { rates: Rates | null } {
  const root = document.documentElement
  return {
    locale: root.lang as Locale,
    currency: root.dataset.currency as Preferences["currency"],
    rates: JSON.parse(root.dataset.rates ?? "null"),
  }
}

const originals = new WeakMap<Text, string>()
export function textNode(source: string) {
  const node = document.createTextNode(message(source, document.documentElement.lang as Locale))
  if (source.trim()) originals.set(node, source)
  return node
}
export function setText(el: Element, source: string) {
  el.replaceChildren(textNode(source))
}
// WebKit sends no click when the text node under a press is replaced before the release, so the same text stays.
function writeText(el: Element, text: string) {
  const [node, ...others] = el.childNodes
  if (node instanceof Text && node.data === text && !others.length) return
  el.textContent = text
}
export function displayYen(n: number, compact = false) {
  const d = display()
  return fiat(n, "JPY", d, d.rates, compact)
}
export function timeLabel(dateTime: string) {
  return new Date(dateTime).toLocaleString(document.documentElement.lang, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

const dayMs = 86_400_000

function localCalendarDay(date: Date) {
  // Project local dates onto UTC so daylight saving cannot change the length of a day.
  const midnight = new Date(0)
  midnight.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate())
  return midnight.getTime() / dayMs
}

export function updateActivityTime(el: HTMLTimeElement) {
  const date = new Date(el.dateTime)
  const now = new Date(Date.now())
  const elapsedMs = date.getTime() - now.getTime()
  const absolute = timeLabel(el.dateTime)
  el.title = absolute
  el.setAttribute("aria-label", absolute)
  const relative = new Intl.RelativeTimeFormat(document.documentElement.lang, {
    numeric: "auto",
    style: "short",
  })
  if (Math.abs(elapsedMs) >= dayMs) {
    writeText(el, relative.format(localCalendarDay(date) - localCalendarDay(now), "day"))
    return
  }

  const elapsed = Math.round(elapsedMs / 1000)
  const units = [
    [3600, "hour"],
    [60, "minute"],
    [1, "second"],
  ] as const
  const [seconds, unit] = units.find(([size]) => Math.abs(elapsed) >= size) ?? units[2]
  writeText(el, relative.format(Math.trunc(elapsed / seconds), unit))
}

export function translateDynamic(root: HTMLElement, locale: Locale) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-i-attr]")) {
    const pairs: Record<string, string> = JSON.parse(el.dataset.iAttr!)
    for (const [attr, source] of Object.entries(pairs))
      el.setAttribute(attr, message(source, locale))
  }
  const iter = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = iter.nextNode(); node; node = iter.nextNode()) {
    if (node instanceof Text) {
      const source = originals.get(node)
      if (source !== undefined) node.data = message(source, locale)
    }
  }
}

export function relabelLinks(root: ParentNode, locale: Locale) {
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[data-locale-path]"))
    a.href = a.dataset.localePath + "?lang=" + locale + a.hash
}

export function updateDisplay() {
  const d = display()
  for (const el of document.querySelectorAll<HTMLElement>("[data-copy]"))
    writeText(el, message(el.dataset.copy!, d.locale))
  for (const el of document.querySelectorAll<HTMLElement>("[data-jpy]"))
    writeText(el, displayYen(Number(el.dataset.jpy), el.hasAttribute("data-compact")))
  translateDynamic(document.body, d.locale)
  for (const el of document.querySelectorAll<HTMLTimeElement>("time[datetime]")) {
    if (el.hasAttribute("data-activity-time")) updateActivityTime(el)
    else writeText(el, timeLabel(el.dateTime))
  }
  document.dispatchEvent(new Event("luster-display"))
}
