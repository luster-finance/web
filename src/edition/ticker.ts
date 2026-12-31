import { h } from "../ui"
import { showFocused } from "./focus-room"
import type { RecentDraw } from "./machine"
import { topSheet } from "./sheet"

const speed = 40 // px per second
const distance = 1_000_000 // px; the track is pulled back each time an item leaves, so this is never reached
const noPulls = "No pulls yet. Be the first."

type PullSelection<Draw> = {
  visible: Draw[]
  canShow: (draw: Draw) => boolean
}

/**
 * Recent pulls as a stock-exchange ticker: one row moving right to left at a constant speed. The track is an
 * endless stream that cycles through the pulls. The cards share a layout origin and are spaced with transforms
 * so removing an offscreen card doesn't change the layout position of the visible ones. Only the track is
 * animated. A new pull becomes the next card to enter. Hover or keyboard focus pauses it, and a card that keyboard
 * focus finds past either edge is brought in whole. With reduced motion the pulls are a still row that scrolls by
 * hand.
 */
export function ticker<Draw extends RecentDraw>(
  track: HTMLElement,
  item: (draw: Draw) => HTMLElement,
  signal: AbortSignal,
) {
  const view = track.parentElement!
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  const placeholders = track.querySelectorAll(":scope > .sk")
  const draws = new WeakMap<Element, Draw>()
  let selection: PullSelection<Draw> = { visible: [], canShow: () => false }
  let emptyMessage = noPulls
  let next = 0
  let leadingSpace = 0
  let animation: Animation | null = null
  let fillFrame: number | undefined
  let detail: { card: HTMLElement; dialog: HTMLDialogElement } | undefined
  let hovered = false,
    focused = false

  // A pull repeated in the stream still opens its coin on a click or tap, but assistive technology and the Tab
  // key meet each pull once.
  const mark = () => {
    const seen = new Set<string>()
    for (const li of track.children as HTMLCollectionOf<HTMLElement>) {
      const repeat = seen.has(li.dataset.signature!)
      seen.add(li.dataset.signature!)
      // aria-hidden="" does not hide in Chromium; only "true" does.
      if (repeat) li.setAttribute("aria-hidden", "true")
      else li.removeAttribute("aria-hidden")
      li.querySelector("button")!.tabIndex = repeat ? -1 : 0
    }
  }
  // While another page opens this row is hidden. Measuring it then would lay out the page being left.
  const shown = () => view.checkVisibility()
  const gap = () => parseFloat(getComputedStyle(track).columnGap) || 0
  const cards = () => Array.from(track.children as HTMLCollectionOf<HTMLElement>)
  const focusedCard = () =>
    track.contains(document.activeElement)
      ? document.activeElement?.closest<HTMLElement>("li[data-signature]")
      : undefined
  const detailCard = () => (detail?.dialog.open ? detail.card : undefined)
  const inView = (cards: HTMLElement[]) => {
    const edge = view.getBoundingClientRect()
    return cards.find((card) => {
      const { left, right, width } = card.getBoundingClientRect()
      return width > 0 && left < edge.right && right > edge.left
    })
  }
  const makeCard = (draw: Draw) => {
    const card = item(draw)
    draws.set(card, draw)
    const button = card.querySelector("button")!
    const open = button.onclick
    button.onclick = function (event) {
      if (view.dataset.mode !== "still") return open?.call(this, event)
      const previous = topSheet()
      const result = open?.call(this, event)
      const dialog = topSheet()
      if (dialog && dialog !== previous) {
        detail = { card, dialog }
        dialog.addEventListener(
          "close",
          () => {
            if (detail?.dialog !== dialog) return
            detail = undefined
            tidyStill()
          },
          { once: true, signal },
        )
      }
      return result
    }
    return card
  }
  // Keeps more than one view of cards queued past the right edge.
  const fill = () => {
    if (!shown()) return
    const spacing = gap()
    const limit = view.clientWidth * 2 + 400
    let left = leadingSpace
    const place = (li: HTMLElement, width: number) => {
      li.style.translate = `${left}px`
      left += width + spacing
    }
    const placed = cards()
    const widths = placed.map((li) => li.getBoundingClientRect().width)
    placed.forEach((li, i) => place(li, widths[i]))
    const latest = selection.visible
    while (latest.length && left - spacing < limit && track.children.length < 64) {
      const li = makeCard(latest[next++ % latest.length])
      track.append(li)
      place(li, li.getBoundingClientRect().width)
      resize.observe(li)
    }
    mark()
  }
  const sync = () => (hovered || focused ? animation?.pause() : animation?.play())
  const clearStillPadding = () => {
    track.style.removeProperty("padding-left")
    track.style.removeProperty("padding-right")
  }
  // The browser cannot scroll left of the row's start, and leaves no room for the focus ring on the right.
  const reveal = (target: HTMLElement) => {
    const card = target.closest("li")
    if (!animation || !card || !target.matches(":focus-visible")) return
    const room = parseFloat(getComputedStyle(view).paddingLeft)
    const edge = view.getBoundingClientRect()
    const { left, right, width } = card.getBoundingClientRect()
    if (left >= edge.left + room && right <= edge.right - room) return
    const place = parseFloat(card.style.translate)
    const past = left < edge.left + room ? place : place + width - (edge.width - 2 * room)
    view.scrollLeft = 0
    animation.currentTime = (Math.max(0, past) / speed) * 1000
  }
  const recycle = () => {
    if (!animation || !shown()) return
    const time = Number(animation.currentTime ?? 0)
    const spacing = gap()
    let shift = leadingSpace
    const gone: Element[] = []
    const selected = focusedCard()
    for (const li of track.children as HTMLCollectionOf<HTMLElement>) {
      const width = li.getBoundingClientRect().width + spacing
      if (li === selected || (time / 1000) * speed - shift < width) break
      shift += width
      gone.push(li)
    }
    if (!gone.length) return
    for (const li of gone) {
      resize.unobserve(li)
      li.remove()
    }
    leadingSpace = 0
    animation.currentTime = time - (shift / speed) * 1000
    fill()
    if (!track.children.length) note(emptyMessage)
  }
  const stopMotion = () => {
    if (fillFrame !== undefined) {
      cancelAnimationFrame(fillFrame)
      fillFrame = undefined
    }
    animation?.cancel()
    animation = null
    leadingSpace = 0
    clearStillPadding()
    for (const li of track.children) resize.unobserve(li)
    delete view.dataset.mode
  }
  const start = () => {
    if (view.dataset.mode === "still") {
      updateStill()
      clearStillPadding()
      view.scrollLeft = 0
    } else {
      track.replaceChildren()
    }
    next = 0
    view.dataset.mode = "run"
    for (const card of track.children) resize.observe(card)
    fill()
    animation = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${-distance}px)` }],
      { duration: (distance / speed) * 1000, easing: "linear" },
    )
    const selected = document.activeElement
    if (focusedCard() && selected instanceof HTMLElement) reveal(selected)
    sync()
  }

  // A row taken out of the page (a new page, or the error page replacing this one) stops for good.
  const dispose = () => {
    clearInterval(timer)
    resize.disconnect()
    detail = undefined
    stopMotion()
  }
  const live = () => {
    if (track.isConnected && !signal.aborted) return true
    dispose()
    return false
  }
  const timer = setInterval(() => live() && recycle(), 1000)
  const resize = new ResizeObserver(() => {
    if (!live() || fillFrame !== undefined) return
    // Refilling may add observed cards. Do it after the current resize notification cycle.
    fillFrame = requestAnimationFrame(() => {
      fillFrame = undefined
      if (!live() || !shown()) return
      const selected = document.activeElement
      if (animation) {
        fill()
        if (focusedCard() && selected instanceof HTMLElement) reveal(selected)
        else if (leadingSpace && !inView(cards())) {
          leadingSpace = 0
          animation.currentTime = 0
          fill()
        }
      } else if (focusedCard()) {
        showFocused(view, selected)
      }
    })
  })
  resize.observe(view)
  view.addEventListener("pointerenter", (event) => {
    hovered = event.pointerType === "mouse"
    sync()
  })
  view.addEventListener("pointerleave", () => {
    hovered = false
    sync()
  })
  view.addEventListener("focusin", (event) => {
    focused = true
    sync()
    if (animation) reveal(event.target as HTMLElement)
    else showFocused(view, event.target)
  })
  view.addEventListener("focusout", (event) => {
    focused = view.contains(event.relatedTarget as Node | null)
    sync()
    // Focus and the coin detail's opener are settled after the event.
    if (!focused && view.dataset.mode === "still") queueMicrotask(tidyStill)
  })
  still.addEventListener(
    "change",
    () => {
      if (view.dataset.mode) show(selection, emptyMessage)
    },
    { signal },
  )
  signal.addEventListener("abort", dispose, { once: true })

  /** Shows the latest pulls. While the row runs, new ones join it as the next to enter. */
  function show(recent: PullSelection<Draw>, empty = noPulls) {
    const known = new Set(selection.visible.map((pull) => pull.signature))
    const joined = recent.visible.some((pull) => !known.has(pull.signature))
    selection = recent
    if (detail && !selection.canShow(draws.get(detail.card)!)) detail = undefined
    emptyMessage = empty
    if (still.matches) updateStill()
    else if (!animation) {
      if (recent.visible.length || focusedCard()) start()
    } else {
      if (joined) next = 0
      restrict()
    }
    note(empty)
  }

  function updateStill() {
    const active = document.activeElement
    const selected = focusedCard() ?? detailCard()
    const stillAlready = view.dataset.mode === "still"
    const left = stillAlready ? selected?.getBoundingClientRect().left : undefined
    if (!stillAlready) stopMotion()
    else clearStillPadding()
    view.dataset.mode = "still"

    const previous = cards()
    const available = new Map<string, HTMLElement>()
    for (const card of previous) {
      const draw = draws.get(card)
      if (!draw || !selection.canShow(draw)) continue
      if (card === selected || !available.has(draw.signature)) available.set(draw.signature, card)
    }
    // If the running row has recycled the opener, put the same button back before the sheet closes.
    if (selected && !track.contains(selected)) available.set(selected.dataset.signature!, selected)
    const ordered = selection.visible.map((draw) => available.get(draw.signature) ?? makeCard(draw))
    // Keep a safe selected pull even after newer pulls push it out of the latest eight.
    const signature = selected?.dataset.signature
    if (signature && available.get(signature) === selected && !ordered.includes(selected))
      ordered.push(selected)
    const keep = new Set(ordered)
    for (const card of previous) if (!keep.has(card)) card.remove()

    let before: HTMLElement | null = null
    // Move the other cards around the selected one so its button never leaves the document.
    for (let i = ordered.length - 1; i >= 0; i--) {
      const card = ordered[i]
      card.style.removeProperty("translate")
      if (card.parentNode !== track || (card !== selected && card.nextSibling !== before))
        track.insertBefore(card, before)
      before = card
    }
    mark()
    focused = track.contains(document.activeElement)
    if (selected && track.contains(selected)) {
      if (left !== undefined) keepStillPosition(selected, left)
      if (focused) showFocused(view, active)
    }
  }

  function tidyStill() {
    if (
      signal.aborted ||
      view.dataset.mode !== "still" ||
      view.contains(document.activeElement) ||
      detailCard()
    )
      return
    if (
      track.style.paddingLeft ||
      track.style.paddingRight ||
      track.children.length > selection.visible.length
    ) {
      updateStill()
      note(emptyMessage)
    }
  }

  function keepStillPosition(card: HTMLElement, left: number) {
    const scroll = view.scrollLeft
    const wanted = scroll + card.getBoundingClientRect().left - left
    // Extend just the edge the scroll offset cannot reach. The cards stay in reading order.
    if (wanted < 0) track.style.paddingLeft = `${-wanted}px`
    else if (wanted > view.scrollWidth - view.clientWidth) {
      const end = track.getBoundingClientRect().right + scroll
      const padding = wanted + view.getBoundingClientRect().right - end
      track.style.paddingRight = `${Math.ceil(padding)}px`
    }
    view.scrollLeft = Math.max(0, wanted)
  }

  function clear(loading = false) {
    selection = { visible: [], canShow: () => false }
    detail = undefined
    if (!view.dataset.mode) return
    stopMotion()
    track.replaceChildren(...(loading ? placeholders : []))
    focused = false
  }

  function restrict() {
    const queued = cards()
    const hidden = new Set(queued.filter((card) => !selection.canShow(draws.get(card)!)))
    if (!hidden.size || !animation) return
    const remaining = queued.filter((card) => !hidden.has(card))
    const selected = focusedCard()
    const anchor = selected && !hidden.has(selected) ? selected : inView(remaining)
    const before = anchor ? parseFloat(anchor.style.translate) : 0
    for (const card of hidden) {
      resize.unobserve(card)
      card.remove()
    }
    if (focused && !view.contains(document.activeElement)) {
      focused = false
      sync()
    }
    if (anchor) {
      fill()
      const shift = parseFloat(anchor.style.translate) - before
      const time = Number(animation.currentTime) + (shift / speed) * 1000
      // A visible anchor may need room ahead of the first remaining card until the ticker moves on.
      if (time < 0) {
        leadingSpace -= (time / 1000) * speed
        fill()
      }
      animation.currentTime = Math.max(0, time)
    } else {
      leadingSpace = 0
      animation.currentTime = 0
      fill()
    }
  }
  /** A message in place of the row. A failed refresh keeps the pulls already shown. */
  function note(text: string) {
    if (selection.visible.length || track.querySelector("li[data-signature]")) return
    if (
      track.firstElementChild?.classList.contains("pull-note") &&
      track.firstElementChild.textContent === text
    )
      return
    stopMotion()
    track.replaceChildren(h("li", { className: "pull-note" }, text))
  }
  return { show, note, clear }
}
