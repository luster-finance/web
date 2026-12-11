import { h } from "../ui"
import type { RecentDraw } from "./machine"

const speed = 40 // px per second
const distance = 1_000_000 // px; the track is pulled back by one item each time one leaves, so this is never reached

/**
 * Recent pulls as a stock-exchange ticker: one row moving right to left at a constant speed. The track is an
 * endless stream that cycles through the pulls. When an item has left on the left, it is removed and the next
 * pull is appended on the right, and the animation is moved back by the same width in the same task, so nothing
 * jumps. Only the track's transform is animated (on the compositor). A new pull becomes the next item to enter.
 * Hover or keyboard focus pauses it. With reduced motion the pulls are a still row that scrolls by hand.
 */
export function ticker(track: HTMLElement, item: (draw: RecentDraw) => HTMLElement) {
  const view = track.parentElement!
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  let pulls: RecentDraw[] = []
  let next = 0
  let pitch = 0
  let animation: Animation | null = null
  let hovered = false,
    focused = false

  // A pull repeated in the stream is shown once to assistive technology and the keyboard.
  const mark = () => {
    const seen = new Set<string>()
    for (const li of track.children as HTMLCollectionOf<HTMLElement>) {
      li.inert = seen.has(li.dataset.signature!)
      seen.add(li.dataset.signature!)
    }
  }
  const append = () => track.append(item(pulls[next++ % pulls.length]))
  const fill = () => {
    if (!pitch) {
      const [first] = track.children
      pitch = first.getBoundingClientRect().width + parseFloat(getComputedStyle(track).columnGap)
    }
    const slots = Math.ceil(view.clientWidth / pitch) + 2
    while (track.children.length < slots) append()
    mark()
  }
  const sync = () => (hovered || focused ? animation?.pause() : animation?.play())
  const recycle = () => {
    if (!animation) return
    const time = Number(animation.currentTime ?? 0)
    const gone = Math.floor(((time / 1000) * speed) / pitch)
    if (!gone) return
    for (let i = 0; i < gone; i++) {
      track.firstElementChild?.remove()
      append()
    }
    animation.currentTime = time - ((gone * pitch) / speed) * 1000
    mark()
  }
  const stop = () => {
    animation?.cancel()
    animation = null
    delete view.dataset.mode
  }
  const start = () => {
    track.replaceChildren(item(pulls[0]))
    next = 1
    pitch = 0
    fill()
    animation = track.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${-distance}px)` }],
      { duration: (distance / speed) * 1000, easing: "linear" },
    )
    view.dataset.mode = "run"
    sync()
  }

  const timer = setInterval(() => {
    if (!track.isConnected) {
      clearInterval(timer)
      stop()
    } else recycle()
  }, 1000)
  new ResizeObserver(() => {
    if (animation) fill()
  }).observe(view)
  view.addEventListener("pointerenter", (event) => {
    hovered = event.pointerType === "mouse"
    sync()
  })
  view.addEventListener("pointerleave", () => {
    hovered = false
    sync()
  })
  view.addEventListener("focusin", () => {
    focused = true
    sync()
  })
  view.addEventListener("focusout", (event) => {
    focused = view.contains(event.relatedTarget as Node | null)
    sync()
  })
  still.addEventListener("change", () => show(pulls))

  /** Shows the latest pulls. While the row runs, new ones join it as the next to enter. */
  function show(latest: RecentDraw[]) {
    const known = new Set(pulls.map((pull) => pull.signature))
    const joined = latest.some((pull) => !known.has(pull.signature))
    pulls = latest
    if (!pulls.length) return note("No pulls yet. Be the first.")
    if (still.matches) {
      stop()
      track.replaceChildren(...pulls.map(item))
      view.dataset.mode = "still"
    } else if (!animation) start()
    else if (joined) next = 0
  }
  /** A message in place of the row. A failed refresh keeps the pulls already shown. */
  function note(text: string) {
    if (pulls.length) return
    stop()
    track.replaceChildren(h("li", { className: "pull-note" }, text))
  }
  return { show, note }
}
