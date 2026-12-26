import { displayedSol, type ShownDrawAmounts } from "../gacha/draw-wallet-ui"

type Box = { left: number; top: number; right: number; bottom: number }

const boxOf = ({ left, top, right, bottom }: DOMRect): Box => ({ left, top, right, bottom })

/** Boxes that only touch, or that rounding moves by less than a pixel, do not cover each other. */
const overlap = (a: Box, b: Box) =>
  Math.min(a.right, b.right) - Math.max(a.left, b.left) >= 1 &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= 1

/** The box of each line of text in the row, without what the elements around it cut off. */
function textIn(row: Element) {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const found: { owner: Element; box: Box }[] = []
  while (walker.nextNode()) {
    const text = walker.currentNode
    const owner = text.parentElement
    if (!owner || !text.nodeValue?.trim() || getComputedStyle(owner).visibility !== "visible")
      continue
    const range = document.createRange()
    range.selectNodeContents(text)
    const boxes = [...range.getClientRects()].map(boxOf)
    for (let node = owner; node !== row && node.parentElement; node = node.parentElement) {
      if (getComputedStyle(node).overflow === "visible") continue
      const room = node.getBoundingClientRect()
      for (const box of boxes) {
        box.left = Math.max(box.left, room.left)
        box.top = Math.max(box.top, room.top)
        box.right = Math.min(box.right, room.right)
        box.bottom = Math.min(box.bottom, room.bottom)
      }
    }
    // Text for screen readers only is cut to one pixel.
    for (const box of boxes)
      if (box.right - box.left > 1 && box.bottom - box.top > 1) found.push({ owner, box })
  }
  return found
}

/** Whether the amount stays within its row and clear of the row's other text, whichever of them is on top. */
function hasRoom(amount: Element) {
  const row = amount.parentElement?.closest("dl, .draw-cost")
  if (!row) return false
  const { left, right } = row.getBoundingClientRect()
  const text = textIn(row)
  return text
    .filter(({ owner }) => amount.contains(owner))
    .every(
      ({ box }) =>
        left - box.left < 1 &&
        box.right - right < 1 &&
        !text.some((other) => !amount.contains(other.owner) && overlap(box, other.box)),
    )
}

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
  // The digits fill about the middle half of their line, so its quarters are their top and bottom.
  const visible = [0.25, 0.5, 0.75].every((part) =>
    [rect.left + inset, rect.left + rect.width / 2, rect.right - inset].every((x) =>
      node.contains(document.elementFromPoint(x, rect.top + rect.height * part)),
    ),
  )
  if (!visible || !hasRoom(node)) return null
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
