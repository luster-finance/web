import { pressedMenu } from "../../menu-press"

const packKey = "lusterPack"
const pageKey = "lusterPage"
const retiredKey = "lusterRetiredPack"
function read(key: string) {
  const value = globalThis.history?.state?.[key]
  return typeof value === "number" ? value : undefined
}

function retiredInTab(id: number) {
  try {
    return sessionStorage.getItem(`${retiredKey}:${id}`) === "1"
  } catch {
    return false
  }
}

type Pair = {
  id: number
  href: string
  onPack: boolean
  restoration: ScrollRestoration
  refreshOnPress: boolean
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
  let steppingBack: Pair | undefined
  let retired = read(retiredKey)
  let moved = false

  function take() {
    if (!opening || opening.href !== location.href || opening.pair?.onPack || steppingBack) return
    const elapsed = performance.now() - lastPress
    // WebKit skips script-added entries more than 10 seconds after the last page interaction.
    const refreshOnPress = elapsed < 0 || elapsed > 9_000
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
    opening.pair = { id, href: opening.href, onPack: true, restoration, refreshOnPress }
  }

  function retreat(pair: Pair) {
    steppingBack = pair
    history.back()
  }

  function pastRetiredEntry() {
    const id = read(packKey)
    if (id === undefined || pressedMenu()) return
    if (id !== retired && id !== read(retiredKey) && !retiredInTab(id)) return
    // History cannot delete a forward entry. If it is visited again, move to its original entry.
    retreat({
      id,
      href: location.href,
      onPack: true,
      restoration: history.scrollRestoration,
      refreshOnPress: false,
    })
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
      !opening ||
      !(event.target instanceof Element) ||
      !event.target.closest(".pack-opening[open] :is(.pack-control, .hit)") ||
      pressedMenu()
    )
      return
    const pair = opening.pair
    if (
      pair?.onPack &&
      pair.refreshOnPress &&
      !steppingBack &&
      location.href === pair.href &&
      read(packKey) === pair.id
    )
      retreat(pair)
    else take()
  }
  for (const type of ["pointerdown", "pointerup", "keydown"])
    window.addEventListener(type, pressed, { capture: true, signal })

  window.addEventListener(
    "popstate",
    () => {
      moved = false
      const step = steppingBack
      steppingBack = undefined
      retired = read(retiredKey) ?? retired
      const pair = step ?? opening?.pair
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
        // Refresh a late entry on interaction by replacing it from the original entry.
        if (onPage && step && opening?.href === pair.href && !pressedMenu()) take()
      } else {
        opening = undefined
        if (!step) pastRetiredEntry()
      }
    },
    { signal },
  )
  window.addEventListener(
    "pagehide",
    () => {
      opening = undefined
      steppingBack = undefined
    },
    { signal },
  )
  document.addEventListener("luster-leave", () => (opening = undefined), { signal })
  if (!signal.aborted) pastRetiredEntry()

  return {
    hold() {
      const href = location.href
      opening = { href }
      const id = read(packKey)
      if (id !== undefined && !steppingBack)
        opening.pair = {
          id,
          href,
          onPack: true,
          restoration: history.scrollRestoration,
          refreshOnPress: true,
        }
      else take()
    },
    release() {
      const pair = opening?.pair
      opening = undefined
      if (!pair || signal.aborted || location.href !== pair.href || pressedMenu()) return
      const onPack = read(packKey) === pair.id
      if (!onPack && read(pageKey) !== pair.id) return
      retired = pair.id
      history.replaceState({ ...history.state, [retiredKey]: retired }, "")
      if (!onPack) {
        // Forward can reach the pack entry before the reloaded page has read this entry's marker.
        try {
          sessionStorage.setItem(`${retiredKey}:${pair.id}`, "1")
        } catch {
          // Keep the history marker and the current document's fallback when storage is unavailable.
        }
      }
      if (onPack && !steppingBack) retreat(pair)
    },
    moved: () => moved,
  }
}
