import { appRouterInstance } from "vinext/shims/navigation"

import { documentPrefetchMayStart, prefetchResumedEvent } from "../document-prefetch-departure"
import { display, setText } from "../i18n/browser"
import { message } from "../i18n/messages"
import { whenIdle } from "../idle"
import { h, loads } from "../ui"
import { indexPoll, inventory, latestPool } from "../v3/api"
import { availableIn } from "../v3/pool"
import type { Inventory } from "../v3/types"
import { mountDrawCost } from "./draw-cost"
import { showFocused } from "./focus-room"
import { marketCardDepartureResumedEvent } from "./market-departure-entry"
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

/** `onDetails` runs once: when no detail of the coins in view is still loading, or after `DETAILS_WAIT_MS`. */
export function bindCoinGrid(market = false, signal?: AbortSignal, onDetails?: () => void) {
  const catalog = document.querySelector<HTMLElement>(market ? ".market-catalog" : ".pool")
  if (catalog && signal) prefetchVisibleCoins(catalog, signal, onDetails)
  const cards = [...document.querySelectorAll<HTMLAnchorElement>(".prize[data-serial]")]
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-filter]")]
  const row = document.querySelector<HTMLElement>(".coin-filters")
  row?.addEventListener("focusin", (event) => showFocused(row, event.target), { signal })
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

// Details took 0.3s on a slow line (1,000 KB/s) and 1.2s at worst on the live site. After 3s the loop stops waiting.
const DETAILS_WAIT_MS = 3_000

function prefetchVisibleCoins(catalog: HTMLElement, signal: AbortSignal, onDetails?: () => void) {
  const dropped = new Set<HTMLAnchorElement>()
  let loading = 0
  let limit: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    clearTimeout(limit)
    if (signal.aborted) return
    onDetails?.()
    onDetails = undefined
  }
  const settle = () => {
    if (!loading) finish()
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (catalog.hasAttribute("data-departing")) return
      for (const entry of entries) {
        const link = entry.target
        if (entry.intersectionRatio < 0.5 || !(link instanceof HTMLAnchorElement)) continue
        loading++
        appRouterInstance.prefetch(link.pathname + link.search, {
          kind: "full",
          lusterPrefetchSettled: () => {
            loading--
            settle()
          },
          lusterPrefetchWanted: () => {
            if (documentPrefetchMayStart()) return true
            if (!signal.aborted) dropped.add(link)
            return false
          },
        } as Parameters<typeof appRouterInstance.prefetch>[1])
        observer.unobserve(link)
      }
      if (onDetails) limit ??= setTimeout(finish, DETAILS_WAIT_MS)
      settle()
    },
    // A phone opens Gacha with only the top of the first cards showing. On a 1440px Market, 200px would add a whole row.
    { rootMargin: "0px 0px 150px", threshold: 0.5 },
  )
  const observe = () => {
    if (catalog.hasAttribute("data-departing")) return
    for (const card of catalog.querySelectorAll("a.prize")) observer.observe(card)
  }
  window.addEventListener(
    prefetchResumedEvent,
    () => {
      if (!documentPrefetchMayStart() || catalog.hasAttribute("data-departing")) return
      for (const link of dropped) if (catalog.contains(link)) observer.observe(link)
      dropped.clear()
    },
    { signal },
  )
  let language = document.documentElement.lang
  let cancel = whenIdle(observe)
  const restartObserving = () => {
    dropped.clear()
    observer.disconnect()
    cancel()
    cancel = whenIdle(observe)
  }
  const resume = () => {
    if (!catalog.hasAttribute("data-departing")) return
    catalog.removeAttribute("data-departing")
    restartObserving()
  }
  catalog.addEventListener(marketCardDepartureResumedEvent, restartObserving, { signal })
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
      clearTimeout(limit)
      cancel()
      observer.disconnect()
    },
    { once: true },
  )
}

export default function marketGrid(signal: AbortSignal) {
  const catalog = document.querySelector<HTMLElement>(".market-catalog")!
  void mountDrawCost(catalog, signal)
  const paint = bindCoinGrid(true, signal)
  const status = document.getElementById("market-fresh")!
  const left = document.getElementById("market-left")!
  const show = ({ index }: Inventory) => {
    const available = availableIn(index)
    paint(available)
    setText(left, available ? `${available.size} of 100 coins left` : "—")
  }
  const known = latestPool()
  if (known) show(known)
  const load = loads()
  const read = async () => {
    if (signal.aborted || !status.isConnected) return
    const current = load()
    try {
      const data = await inventory({ limit: 1 })
      if (signal.aborted || !current()) return
      show(data)
      status.replaceChildren()
      schedule(data.index)
    } catch {
      if (signal.aborted || !current()) return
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
