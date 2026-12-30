import { h } from "../ui"
import { showFocused } from "./focus-room"
import type { RecentDraw } from "./machine"

const speed = 40 // px per second
const distance = 1_000_000 // px; the track is pulled back each time an item leaves, so this is never reached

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
  const draws = new WeakMap<Element, Draw>()
  let pulls: Draw[] = []
  let next = 0
  let leadingSpace = 0
  let animation: Animation | null = null
  let fillFrame: number | undefined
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
    const cards = Array.from(track.children as HTMLCollectionOf<HTMLElement>)
    const widths = cards.map((li) => li.getBoundingClientRect().width)
    cards.forEach((li, i) => place(li, widths[i]))
    while (left - spacing < limit && track.children.length < 64) {
      const draw = pulls[next++ % pulls.length]
      const li = item(draw)
      draws.set(li, draw)
      track.append(li)
      place(li, li.getBoundingClientRect().width)
      resize.observe(li)
    }
    mark()
  }
  const sync = () => (hovered || focused ? animation?.pause() : animation?.play())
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
    for (const li of track.children as HTMLCollectionOf<HTMLElement>) {
      const width = li.getBoundingClientRect().width + spacing
      if ((time / 1000) * speed - shift < width) break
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
  }
  const stop = () => {
    if (fillFrame !== undefined) {
      cancelAnimationFrame(fillFrame)
      fillFrame = undefined
    }
    animation?.cancel()
    animation = null
    for (const li of track.children) resize.unobserve(li)
    delete view.dataset.mode
  }
  const start = () => {
    track.replaceChildren()
    next = 0
    leadingSpace = 0
    view.dataset.mode = "run"
    fill()
    animation = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${-distance}px)` }],
      { duration: (distance / speed) * 1000, easing: "linear" },
    )
    sync()
  }

  // A row taken out of the page (a new page, or the error page replacing this one) stops for good.
  const dispose = () => {
    clearInterval(timer)
    resize.disconnect()
    stop()
  }
  const live = () => {
    if (track.isConnected && !signal.aborted) return true
    dispose()
    return false
  }
  const timer = setInterval(() => live() && recycle(), 1000)
  const resize = new ResizeObserver(() => {
    if (!live() || !animation || fillFrame !== undefined) return
    // Refilling may add observed cards. Do it after the current resize notification cycle.
    fillFrame = requestAnimationFrame(() => {
      fillFrame = undefined
      if (live() && animation) fill()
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
  })
  still.addEventListener(
    "change",
    () => {
      if (pulls.length) show(pulls)
    },
    { signal },
  )
  signal.addEventListener("abort", dispose, { once: true })

  /** Shows the latest pulls. While the row runs, new ones join it as the next to enter. */
  function show(
    latest: Draw[],
    empty = "No pulls yet. Be the first.",
    canShow?: (draw: Draw) => boolean,
  ) {
    const known = new Set(pulls.map((pull) => pull.signature))
    const joined = latest.some((pull) => !known.has(pull.signature))
    const same =
      pulls.length === latest.length &&
      pulls.every((pull, i) => pull.signature === latest[i].signature)
    pulls = latest
    if (!pulls.length) return note(empty)
    if (still.matches) {
      if (same && view.dataset.mode === "still") return
      if (canShow && view.dataset.mode === "still") return updateStill()
      stop()
      track.replaceChildren(...pulls.map(item))
      view.dataset.mode = "still"
    } else if (!animation) start()
    else {
      if (joined) next = 0
      if (canShow) restrict(canShow)
    }
  }
  function clear() {
    pulls = []
    stop()
    track.replaceChildren()
  }
  function updateStill() {
    const existing = new Map(
      Array.from(track.children as HTMLCollectionOf<HTMLElement>, (card) => [
        card.dataset.signature,
        card,
      ]),
    )
    const cards = pulls.map((draw) => {
      const card = existing.get(draw.signature)
      existing.delete(draw.signature)
      return card ?? item(draw)
    })
    for (const card of existing.values()) card.remove()
    // Move the other cards around the focused one. Reinserting the focused card would blur it.
    let before: HTMLElement | null = null
    for (const card of cards.reverse()) {
      if (
        !card.contains(document.activeElement) &&
        (card.parentNode !== track || card.nextSibling !== before)
      )
        track.insertBefore(card, before)
      before = card
    }
  }
  function restrict(canShow: (draw: Draw) => boolean) {
    const cards = Array.from(track.children as HTMLCollectionOf<HTMLElement>)
    const hidden = new Set(cards.filter((card) => !canShow(draws.get(card)!)))
    if (!hidden.size || !animation) return
    const remaining = cards.filter((card) => !hidden.has(card))
    const edge = view.getBoundingClientRect().left
    const anchor =
      remaining.find((card) => card.contains(document.activeElement)) ??
      remaining.find((card) => card.getBoundingClientRect().right > edge)
    const before = anchor ? parseFloat(anchor.style.translate) : 0
    for (const card of hidden) {
      resize.unobserve(card)
      card.remove()
    }
    if (focused && !view.contains(document.activeElement)) {
      focused = false
      sync()
    }
    fill()
    if (anchor) {
      const shift = parseFloat(anchor.style.translate) - before
      const time = Number(animation.currentTime) + (shift / speed) * 1000
      // If removing cards would move the anchor before time zero, leave that space until it scrolls away.
      if (time < 0) {
        leadingSpace -= (time / 1000) * speed
        fill()
      }
      animation.currentTime = Math.max(0, time)
    }
  }
  /** A message in place of the row. A failed refresh keeps the pulls already shown. */
  function note(text: string) {
    if (pulls.length) return
    if (
      track.firstElementChild?.classList.contains("pull-note") &&
      track.firstElementChild.textContent === text
    )
      return
    stop()
    track.replaceChildren(h("li", { className: "pull-note" }, text))
  }
  return { show, note, clear }
}
