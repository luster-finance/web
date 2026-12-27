import { pressedMenu } from "../../menu-press"

const packKey = "lusterPack"
const pageKey = "lusterPage"
function read(key: string) {
  const value = history.state?.[key]
  return typeof value === "number" ? value : undefined
}
const pressWindowMs = 9_000

type Pair = {
  id: number
  href: string
  onPack: boolean
  restoration: ScrollRestoration
}

export type BackGuard = {
  hold(): void
  release(): void
  /** Whether the latest Back or Forward stayed between the two entries of the opening. */
  moved(): boolean
}

/** Tracks activation for the pack only. History stays untouched until the pack is shown. */
export function backGuard(signal: AbortSignal, linkedPressAt?: number): BackGuard {
  let lastPress =
    linkedPressAt === undefined ? -Infinity : performance.now() - (Date.now() - linkedPressAt)
  let opening: { href: string; pair?: Pair } | undefined
  let cleanup: Pair | undefined
  let moved = false

  function take() {
    if (!opening || opening.href !== location.href || opening.pair?.onPack || cleanup) return
    const elapsed = performance.now() - lastPress
    // WebKit skips script-added entries more than 10 seconds after the last page interaction.
    if (elapsed < 0 || elapsed > pressWindowMs) return
    const id = Date.now()
    const restoration = history.scrollRestoration
    // Vinext restores these coordinates on traversal, including URLs with a hash.
    history.replaceState(
      { ...history.state, [pageKey]: id, __vinext_scrollX: scrollX, __vinext_scrollY: scrollY },
      "",
    )
    history.scrollRestoration = "manual"
    history.pushState({ [packKey]: id }, "")
    history.scrollRestoration = restoration
    opening.pair = { id, href: opening.href, onPack: true, restoration }
  }

  function pressed(event: Event) {
    if (!event.isTrusted) return
    if (event.type === "keydown") {
      const { key, repeat } = event as KeyboardEvent
      if (repeat || (key !== "Enter" && key !== " ")) return
    } else {
      const { button, isPrimary } = event as PointerEvent
      if (button !== 0 || !isPrimary) return
    }
    lastPress = performance.now()
    if (
      opening &&
      event.target instanceof Element &&
      event.target.closest(".pack-opening[open] :is(.pack-control, .hit)")
    )
      take()
  }
  for (const type of ["pointerdown", "pointerup", "keydown"])
    window.addEventListener(type, pressed, { capture: true, signal })

  window.addEventListener(
    "popstate",
    () => {
      moved = false
      const pair = cleanup ?? opening?.pair
      const onPack = pair && read(packKey) === pair.id
      const onPage = pair && read(pageKey) === pair.id && !onPack
      if (pair && location.href === pair.href && (pair.onPack ? onPage : onPack)) {
        moved = true
        pair.onPack = !pair.onPack
        if (onPage)
          setTimeout(() => {
            if (location.href === pair.href && read(pageKey) === pair.id)
              history.scrollRestoration = pair.restoration
          })
      } else opening = undefined
      cleanup = undefined
    },
    { signal },
  )
  window.addEventListener(
    "pagehide",
    () => {
      opening = undefined
      cleanup = undefined
    },
    { signal },
  )
  document.addEventListener("luster-leave", () => (opening = undefined), { signal })

  return {
    hold() {
      const href = location.href
      opening = { href }
      const id = read(packKey)
      if (id !== undefined && !cleanup)
        opening.pair = { id, href, onPack: true, restoration: history.scrollRestoration }
      else take()
    },
    release() {
      const pair = opening?.pair
      opening = undefined
      if (
        !pair?.onPack ||
        cleanup ||
        signal.aborted ||
        location.href !== pair.href ||
        read(packKey) !== pair.id ||
        pressedMenu()
      )
        return
      cleanup = pair
      history.back()
    },
    moved: () => moved,
  }
}
