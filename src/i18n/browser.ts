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
export function updateDisplay() {
  const d = display()
  for (const el of document.querySelectorAll<HTMLElement>("[data-copy]"))
    el.textContent = message(el.dataset.copy!, d.locale)
  for (const el of document.querySelectorAll<HTMLElement>("[data-jpy]"))
    el.textContent = displayYen(Number(el.dataset.jpy), el.hasAttribute("data-compact"))
  for (const el of document.querySelectorAll<HTMLElement>("[data-i-attr]")) {
    const pairs: Record<string, string> = JSON.parse(el.dataset.iAttr!)
    for (const [attr, source] of Object.entries(pairs))
      el.setAttribute(attr, message(source, d.locale))
  }
  for (const el of document.querySelectorAll<HTMLTimeElement>(
    "time[data-localized-time][datetime]",
  ))
    el.textContent = timeLabel(el.dateTime)
  const iter = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = iter.nextNode(); node; node = iter.nextNode()) {
    if (node instanceof Text) {
      const source = originals.get(node)
      if (source !== undefined) node.data = message(source, d.locale)
    }
  }
  document.dispatchEvent(new Event("luster-display"))
}
