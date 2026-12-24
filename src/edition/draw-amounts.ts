import { displayedSol, type ShownDrawAmounts } from "../gacha/draw-wallet-ui"

function visibleAmount(node: Element | null | undefined) {
  if (!node || node.querySelector(".sk") || getComputedStyle(node).visibility !== "visible")
    return null
  const range = document.createRange()
  range.selectNodeContents(node)
  const rect = range.getBoundingClientRect()
  const viewport = window.visualViewport
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  if (
    !rect.width ||
    !rect.height ||
    rect.left < left ||
    rect.right > left + (viewport?.width ?? innerWidth) ||
    rect.top < top ||
    rect.bottom > top + (viewport?.height ?? innerHeight)
  )
    return null
  const inset = Math.min(1, rect.width / 4)
  const y = rect.top + rect.height / 2
  const visible = [rect.left + inset, rect.left + rect.width / 2, rect.right - inset].every((x) =>
    node.contains(document.elementFromPoint(x, y)),
  )
  if (!visible) return null
  return displayedSol(node.textContent ?? "")
}

/** Keep what the buyer could read next to the specific button at the time they pressed it. */
export function shownDrawAmounts(
  button: EventTarget | null | undefined,
): ShownDrawAmounts | undefined {
  if (!(button instanceof Element)) return
  const panel = button.closest("#m-action")?.closest(".machine")
  const row = document.getElementById(button.getAttribute("aria-describedby") ?? "")
  return {
    price: visibleAmount(
      panel?.querySelector("#m-price") ?? row?.querySelector(".draw-cost-price"),
    ),
    cost: visibleAmount(
      panel?.querySelector(".network-cost dd") ?? row?.querySelector(".draw-cost-fee"),
    ),
  }
}
