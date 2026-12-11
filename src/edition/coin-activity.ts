import { display, updateActivityTime } from "../i18n/browser"
import { explorer, h, short } from "../ui"
import type { Detail } from "../v3/types"
import {
  activityEvents,
  activityPrice,
  type ActivityEvent,
  type ActivityKind,
  type ActivityTrade,
} from "./coin-activity-data"

// Lucide icon paths, ISC. See /licenses/lucide.txt.
const icons: Record<ActivityKind, string> = {
  mint: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4m2-2h-4"/><circle cx="4" cy="20" r="2"/>',
  transfer: '<path d="M8 3 4 7l4 4M4 7h16m-4 14 4-4-4-4m4 4H4"/>',
  sale: '<path d="m2.05 2.05 1.099-.028a1 1 0 0 1 1.008.815l2.69 14.347A1 1 0 0 0 7.83 18H18"/><path d="M4.563 5h16.435a1 1 0 0 1 .981 1.204l-1.026 6.226A2 2 0 0 1 18.962 14H6.25"/><circle cx="18" cy="20" r="2"/><circle cx="8" cy="20" r="2"/>',
  listing:
    '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2 0 0 0 3.42 0l6.58-6.58a2.426 2 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  burn: '<path d="M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"/>',
}

type ActivityDetail = Detail & { reviewTrades?: ActivityTrade[] }
const PAGE_SIZE = 10
const columns = ["event", "price", "from", "to", "time"]
const head = (loading = false) =>
  h(
    "div",
    { className: "coin-activity-line coin-activity-head", role: loading ? null : "row" },
    columns.map((column) =>
      h("span", { role: loading ? null : "columnheader" }, `activity.${column}`),
    ),
  )

function eventRow(event: ActivityEvent, pool: string, me?: string) {
  const icon = h("span", { className: "coin-activity-icon", ariaHidden: "true" })
  icon.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[event.kind]}</svg>`

  const party = (owner: string) => {
    const alias = owner === pool ? "activity.pool" : owner === me ? "activity.you" : null
    return h(
      "a",
      {
        className: alias ? "coin-activity-alias" : "coin-activity-address",
        href: explorer("address", owner),
        title: owner,
        target: "_blank",
        rel: "noopener noreferrer",
      },
      alias ?? short(owner),
      h("span", { className: "sr-only" }, " (opens in a new tab)"),
    )
  }
  const empty = () => h("span", { className: "coin-activity-dash" }, "—")
  const price = activityPrice(event.price, display().locale)
  const date = event.time
    ? h("time", {
        dateTime: new Date(event.time * 1000).toISOString(),
        dataset: { activityTime: "" },
      })
    : null
  if (date) updateActivityTime(date)

  return h(
    "div",
    { className: "coin-activity-line", role: "row" },
    h(
      "span",
      { className: "coin-activity-event", role: "cell" },
      icon,
      h("b", {}, `activity.${event.kind}`),
    ),
    h("span", { className: "coin-activity-price", role: "cell" }, price ?? empty()),
    h(
      "div",
      { className: "coin-activity-parties", role: "presentation" },
      h("span", { role: "cell" }, event.from ? party(event.from) : empty()),
      h(
        "span",
        { role: "cell" },
        event.to &&
          h(
            "span",
            { className: "coin-activity-mobile-label", ariaHidden: event.from ? "true" : null },
            event.from ? "→" : "activity.to",
          ),
        event.to ? party(event.to) : empty(),
      ),
    ),
    h(
      "span",
      { className: "coin-activity-time", role: "cell" },
      date ?? empty(),
      event.signature &&
        h(
          "a",
          {
            href: explorer("tx", event.signature),
            target: "_blank",
            rel: "noopener noreferrer",
            ariaLabel: "activity.transaction",
          },
          "↗",
        ),
    ),
  )
}

function stateMessage(text: string, retry?: () => void) {
  return h(
    "div",
    { className: "coin-activity coin-activity-state", role: retry ? "alert" : "status" },
    h("p", {}, text),
    retry &&
      h(
        "button",
        { type: "button", className: "btn btn-secondary small", onclick: retry },
        "Retry",
      ),
  )
}

export function coinActivity({
  serial,
  detail,
  failed,
  me,
  retry,
}: {
  serial: number
  detail: ActivityDetail | null
  failed: boolean
  me?: string
  retry: () => void
}) {
  if (failed) return stateMessage("activity.error", retry)
  if (!detail)
    return h(
      "div",
      {
        className: "coin-activity",
        role: "status",
        ariaLabel: "activity.loading",
        ariaBusy: "true",
      },
      h(
        "div",
        { className: "coin-activity-grid", ariaHidden: "true" },
        head(true),
        [0, 1, 2].map(() =>
          h(
            "div",
            { className: "coin-activity-line coin-activity-skeleton" },
            columns.map(() => h("span", { className: "sk" })),
          ),
        ),
      ),
    )

  const trades = import.meta.env.MODE === "design-review" ? detail.reviewTrades : undefined
  const events = activityEvents({ serial, detail, trades })
  const incomplete = !!(detail.index.historyError || detail.index.scanning || detail.index.backlog)
  if (
    !events ||
    (!events.length && (!detail.index.indexedAt || detail.asset.indexed === false || incomplete))
  )
    return stateMessage("activity.error", retry)
  if (!events.length) return stateMessage("activity.empty")

  const { pool } = detail
  const rows = h("div", { className: "coin-activity-rowgroup", role: "rowgroup" })
  const table = h(
    "div",
    { className: "coin-activity coin-activity-grid", role: "table", ariaLabel: "Activity" },
    head(),
    rows,
  )
  const more = h(
    "button",
    { className: "btn btn-secondary small", type: "button", onclick: showMore },
    "activity.more",
  )
  const root = h(
    "div",
    { className: "coin-activity-results" },
    table,
    more,
    incomplete && h("p", { className: "fine" }, "activity.incomplete"),
  )
  let shown = 0
  function showMore() {
    const next = events?.slice(shown, shown + PAGE_SIZE) ?? []
    const batch = next.map((event) => eventRow(event, pool, me))
    rows.append(...batch)
    shown += next.length
    if (shown >= (events?.length ?? 0)) {
      if (document.activeElement === more && batch[0]) {
        batch[0].tabIndex = -1
        batch[0].focus()
      }
      more.remove()
    }
  }
  showMore()
  return root
}
