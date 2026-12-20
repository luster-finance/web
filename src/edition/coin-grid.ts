import { appRouterInstance } from "vinext/shims/navigation"

import { display, setText } from "../i18n/browser"
import { message } from "../i18n/messages"
import { whenIdle } from "../idle"
import { h } from "../ui"
import { indexPoll, inventory, latestPool } from "../v3/api"
import type { Inventory } from "../v3/types"
import { bindSortFilter } from "./sort-filter"

function restoreResultsPosition(list: HTMLElement) {
  const { top, bottom } = list.getBoundingClientRect()
  const header = document.querySelector(".site-header")?.getBoundingClientRect().bottom ?? 0
  if (bottom > header) return
  const from = scrollY
  const to = Math.max(0, from + top - header)
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    window.scrollTo(0, to)
    return
  }
  const start = performance.now()
  const scope = new AbortController()
  const stop = () => scope.abort()
  for (const event of ["pointerdown", "wheel", "keydown", "pagehide"])
    window.addEventListener(event, stop, { signal: scope.signal, passive: true })
  function scroll(now: number) {
    if (scope.signal.aborted) return
    const progress = Math.min(1, (now - start) / 300)
    window.scrollTo(0, from + (to - from) * (1 - (1 - progress) ** 3))
    if (progress === 1) stop()
    else requestAnimationFrame(scroll)
  }
  requestAnimationFrame(scroll)
}

export function bindCoinGrid(market = false, signal?: AbortSignal) {
  const cards = [...document.querySelectorAll<HTMLAnchorElement>(".prize[data-serial]")]
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-filter]")]
  const content = document.getElementById("market-filter-fields")
  const trigger = document.querySelector<HTMLButtonElement>("#market-sort-filter")
  const list = document.querySelector<HTMLElement>(".market-catalog .prizes")
  const inputs = [...(content?.querySelectorAll("input") ?? [])]
  let filter = ""
  let committed = new Set(inputs.filter((input) => input.defaultChecked))
  let displayed = committed
  let paintedOrder = "descending"
  const matches = (selection: Set<HTMLInputElement>) => {
    const facets = new Map<string, Set<string>>()
    for (const input of selection) {
      const key = input.closest<HTMLElement>("[data-market-filter]")?.dataset.marketFilter
      if (!key) continue
      if (!facets.has(key)) facets.set(key, new Set())
      facets.get(key)!.add(input.value)
    }
    const constraints = [...facets]
    return (card: HTMLAnchorElement) =>
      (!filter || (market ? card.dataset.state : card.dataset.tier) === filter) &&
      constraints.every(([key, values]) => values.has(card.dataset[key] ?? ""))
  }
  const settings =
    content && trigger
      ? bindSortFilter({
          trigger,
          content,
          label: "Sort & filter",
          clearLabel: "Reset",
          applyLabel: () => {
            const draft = new Set(inputs.filter((input) => input.checked))
            const count = cards.filter(matches(draft)).length
            return message(
              count === 1 ? "Show 1 result" : "Show " + count + " results",
              display().locale,
            )
          },
          badgeCount: () => [...committed].filter((input) => !input.defaultChecked).length,
          onOpen: () => {
            for (const input of inputs) input.checked = committed.has(input)
          },
          onClear: () => {
            for (const input of inputs) input.checked = input.defaultChecked
          },
          onApply: () => {
            committed = new Set(inputs.filter((input) => input.checked))
          },
          onClose: () => {
            if (displayed === committed || signal?.aborted || !list) return
            displayed = committed
            const order = [...committed].find((input) => input.type === "radio")?.value
            if (order && order !== paintedOrder) {
              paintedOrder = order
              const positions = [...cards].sort((a, b) => {
                const serial = Number(a.dataset.serial) - Number(b.dataset.serial)
                if (order === "serial") return serial
                const value = Number(a.dataset.value) - Number(b.dataset.value)
                return (order === "ascending" ? value : -value) || serial
              })
              list.append(...positions.map((card) => card.parentElement!))
            }
            apply()
            restoreResultsPosition(list)
          },
        })
      : undefined
  if (settings) signal?.addEventListener("abort", () => settings.dispose(), { once: true })
  if (content && trigger) {
    content.hidden = false
    trigger.disabled = false
    document.addEventListener("luster-display", () => settings?.refresh(), { signal })
  }
  const apply = () => {
    let count = 0
    const include = matches(displayed)
    for (const card of cards) {
      const match = include(card)
      card.parentElement!.hidden = !match
      if (match) count++
    }
    const empty = document.querySelector<HTMLElement>(".filtered-empty")
    if (empty) empty.hidden = count > 0
  }
  for (const button of buttons) {
    button.onclick = () => {
      filter = button.dataset.filter ?? ""
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === button))
      apply()
      settings?.refresh()
    }
    button.removeAttribute("aria-disabled")
  }
  return (available: ReadonlySet<number> | null) => {
    for (const card of cards) {
      const serial = Number(card.dataset.serial)
      const state = available ? (available.has(serial) ? "pool" : "drawn") : "unknown"
      if (market) {
        const odds = card.querySelector<HTMLElement>("[data-pool-odds]")!
        setText(odds, state === "pool" && available ? "Draw odds: 1/" + available.size : "")
      }
      card.dataset.state = state
      card.classList.toggle("gone", !market && state === "drawn")
      setText(
        card.querySelector(".prize-left")!,
        state === "drawn"
          ? "Drawn"
          : market
            ? state === "pool"
              ? "In gacha"
              : "Ownership unavailable"
            : "",
      )
    }
    apply()
    settings?.refresh()
  }
}

function showMarketCardPress(catalog: HTMLElement, signal: AbortSignal) {
  const list = catalog.querySelector(".prizes")
  let pending: HTMLAnchorElement | null = null
  let contextMenu = false
  const clear = () => {
    window.removeEventListener("beforeunload", clear)
    pending?.removeAttribute("data-opening")
    pending = null
  }
  const resetGesture = () => {
    contextMenu = false
  }
  list?.addEventListener(
    "contextmenu",
    () => {
      contextMenu = true
    },
    { signal },
  )
  for (const event of ["pointerdown", "keydown"])
    list?.addEventListener(event, resetGesture, { signal })
  // The site router handles the same ordinary click on document. Leave link activation,
  // modifier keys and navigation ordering to the browser and router.
  document.body.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const link =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
      if (
        !link ||
        link.target ||
        link.hasAttribute("download") ||
        link.relList.contains("external")
      )
        return
      clear()
      if (!contextMenu && list?.contains(link) && link.matches("a.prize[data-serial]")) {
        catalog.setAttribute("data-departing", "")
        pending = link
        link.setAttribute("data-opening", "")
        // WebKit can keep this document when both an RSC and its document fallback fail.
        // beforeunload fires on the fallback attempt even when pagehide never follows.
        window.addEventListener("beforeunload", clear, { once: true, signal })
      }
    },
    { signal },
  )
  for (const event of ["pagehide", "pageshow", "popstate", "error", "unhandledrejection"])
    window.addEventListener(event, clear, { signal })
  window.navigation?.addEventListener("navigateerror", clear, { signal })
  signal.addEventListener("abort", clear, { once: true })
}

function prefetchVisibleCoins(catalog: HTMLElement, signal: AbortSignal) {
  const observer = new IntersectionObserver(
    (entries) => {
      if (catalog.hasAttribute("data-departing")) return
      for (const entry of entries) {
        const link = entry.target
        if (entry.intersectionRatio < 0.5 || !(link instanceof HTMLAnchorElement)) continue
        appRouterInstance.prefetch(link.pathname + link.search, { kind: "full" })
        observer.unobserve(link)
      }
    },
    { threshold: 0.5 },
  )
  const observe = () => {
    if (catalog.hasAttribute("data-departing")) return
    for (const card of catalog.querySelectorAll("a.prize")) observer.observe(card)
  }
  let language = document.documentElement.lang
  let cancel = whenIdle(observe)
  const resume = () => {
    if (!catalog.hasAttribute("data-departing")) return
    catalog.removeAttribute("data-departing")
    observer.disconnect()
    cancel()
    cancel = whenIdle(observe)
  }
  // A failed document request can leave WebKit on Market without pagehide. Resume
  // on a new interaction there, or when Back restores the same document.
  for (const event of ["pointerdown", "keydown", "wheel"])
    catalog.addEventListener(event, resume, { passive: true, signal })
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) resume()
    },
    { signal },
  )
  const changeLanguage = () => {
    if (language === document.documentElement.lang) return
    language = document.documentElement.lang
    cancel()
    observer.disconnect()
    cancel = whenIdle(observe)
  }
  document.addEventListener("luster-display", changeLanguage, { signal })
  signal.addEventListener(
    "abort",
    () => {
      cancel()
      observer.disconnect()
    },
    { once: true },
  )
}

export default function marketGrid(signal: AbortSignal) {
  const catalog = document.querySelector<HTMLElement>(".market-catalog")!
  showMarketCardPress(catalog, signal)
  prefetchVisibleCoins(catalog, signal)
  const paint = bindCoinGrid(true, signal)
  const status = document.getElementById("market-fresh")!
  const left = document.getElementById("market-left")!
  const show = ({ index }: Inventory) => {
    const available = index.indexedAt ? index.pool?.availableSerials : null
    paint(available ? new Set(available) : null)
    setText(left, available ? `${available.length} of 100 coins left` : "—")
  }
  const known = latestPool()
  if (known) show(known)
  const read = async () => {
    if (signal.aborted || !status.isConnected) return
    try {
      const data = await inventory({ limit: 1 })
      if (signal.aborted) return
      show(data)
      status.replaceChildren()
      schedule(data.index)
    } catch {
      if (signal.aborted) return
      paint(null)
      setText(left, "—")
      status.replaceChildren(
        h("span", {}, "Pool unavailable"),
        " ",
        h("button", { type: "button", className: "link-button", onclick: read }, "Retry"),
      )
    }
  }
  const schedule = indexPoll(read, signal)
  void read()
}
