import { explorerUrl } from "./chain.ts"
import { textNode, timeLabel } from "./i18n/browser"
import { message } from "./i18n/messages"
type Child = Node | string | number | null | undefined | false | Child[]
// Small DOM helpers shared by every page.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null) continue
    if (
      node instanceof HTMLAnchorElement &&
      key === "href" &&
      (value === "/" || value === "/profile")
    ) {
      node.dataset.localePath = value
      node.href = new URLSearchParams(location.search).has("lang")
        ? value + "?lang=" + document.documentElement.lang
        : value
      continue
    }
    if (typeof value === "string" && ["ariaLabel", "title", "alt", "placeholder"].includes(key)) {
      const attr = key === "ariaLabel" ? "aria-label" : key
      node.setAttribute(
        attr,
        message(value, document.documentElement.lang as import("./i18n/preferences").Locale),
      )
      node.dataset.iAttr = JSON.stringify({
        ...JSON.parse(node.dataset.iAttr ?? "{}"),
        [attr]: value,
      })
      continue
    }
    if (key === "dataset") Object.assign(node.dataset, value)
    else if (
      (typeof value === "string" || typeof value === "number" || typeof value === "boolean") &&
      (key.startsWith("aria") || key === "role" || key === "for")
    )
      node.setAttribute(
        key === "for" ? "for" : key.replace(/^aria([A-Z])/, (_, c) => "aria-" + c.toLowerCase()),
        String(value),
      )
    else if (key in node) Reflect.set(node, key, value)
    else if (typeof value === "string" || typeof value === "number" || value === true)
      node.setAttribute(key, String(value))
  }
  const append = (child: Child): void => {
    if (Array.isArray(child)) child.forEach(append)
    else if (child != null && child !== false)
      node.append(child instanceof Node ? child : textNode(String(child)))
  }
  children.forEach(append)
  return node
}
export const short = (value?: string | null) =>
  value ? value.slice(0, 4) + "…" + value.slice(-4) : ""
export const ext = (href: string, text: string, cls = "ext") =>
  h(
    "a",
    { href, target: "_blank", rel: "noopener noreferrer", className: cls },
    text,
    h("span", { className: "sr-only" }, " (opens in a new tab)"),
    h("span", { ariaHidden: "true" }, " ↗"),
  )
export const explorer = (kind: "address" | "tx", value: string) => explorerUrl(kind, value)
export const pad2 = (n?: number) => String(n).padStart(2, "0")
export const number = (n: number) => new Intl.NumberFormat("en-US").format(n)
export function ago(ms: number | null) {
  if (ms == null) return "never"
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}
export const when = (seconds: number | null) =>
  seconds
    ? new Date(seconds * 1000).toLocaleString(document.documentElement.lang, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : ""
/** "3 d left" for a Unix time in seconds; "expired" once it has passed. */
export function timeLeft(seconds: number, now = Date.now()) {
  const left = seconds - now / 1000
  if (left <= 0) return "expired"
  if (left < 3600) return `${Math.max(1, Math.round(left / 60))} min left`
  if (left < 86_400) return `${Math.round(left / 3600)} h left`
  return `${Math.round(left / 86_400)} d left`
}
export function timeElement(seconds: number | null) {
  if (seconds == null) return h("time", {})
  const dateTime = new Date(seconds * 1000).toISOString()
  return h("time", { dateTime, dataset: { localizedTime: "" } }, timeLabel(dateTime))
}
export const status = (label: string, tone = "") =>
  h("span", { className: "label-status " + tone }, label)

// Each call starts a new load and returns `current()`, true only while no newer load has started. Pages check it
// before rendering, so a slow, superseded response (another filter, page or wallet) never overwrites newer state.
export function loads() {
  let generation = 0
  return () => {
    const id = ++generation
    return () => id === generation
  }
}
// Disables every button inside `root` until the next render replaces them.
export const lock = (root: HTMLElement) =>
  root.querySelectorAll("button").forEach((b) => {
    b.disabled = true
  })
