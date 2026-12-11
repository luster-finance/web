import { setText } from "../i18n/browser"
import { h } from "../ui"
import { inventory, syncIfStale } from "../v3/api"

export function bindCoinGrid(market = false) {
  const cards = [...document.querySelectorAll<HTMLAnchorElement>(".prize[data-serial]")]
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-filter]")]
  const facets = [...document.querySelectorAll<HTMLSelectElement>("[data-market-filter]")]
  let filter = ""
  const apply = () => {
    let count = 0
    for (const card of cards) {
      const match =
        (!filter || (market ? card.dataset.state : card.dataset.tier) === filter) &&
        facets.every(
          (select) => !select.value || card.dataset[select.dataset.marketFilter!] === select.value,
        )
      card.parentElement!.hidden = !match
      if (match) count++
    }
    const empty = document.querySelector<HTMLElement>(".filtered-empty")
    if (empty) empty.hidden = count > 0
  }
  for (const facet of facets) facet.onchange = apply
  for (const button of buttons)
    button.onclick = () => {
      filter = button.dataset.filter ?? ""
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === button))
      apply()
    }
  return (available: ReadonlySet<number> | null) => {
    for (const card of cards) {
      const serial = Number(card.dataset.serial)
      const state = available ? (available.has(serial) ? "pool" : "drawn") : "unknown"
      if (market) {
        const odds = card.querySelector<HTMLElement>("[data-pool-odds]")!
        odds.textContent = state === "pool" && available ? "1/" + available.size : ""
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
            : "#" + String(serial).padStart(2, "0"),
      )
    }
    apply()
  }
}

export default function marketGrid() {
  const paint = bindCoinGrid(true)
  const status = document.getElementById("market-fresh")!
  const read = async () => {
    try {
      const { index } = await inventory({ limit: 1 })
      const available = index.pool?.availableSerials
      paint(available ? new Set(available) : null)
      setText(status, available ? `${available.length} of 100 coins left` : "Pool not read yet")
      syncIfStale(index, () => void read())
    } catch {
      paint(null)
      status.replaceChildren(
        h("span", {}, "Pool unavailable"),
        " ",
        h("button", { type: "button", className: "link-button", onclick: read }, "Retry"),
      )
    }
  }
  void read()
}
