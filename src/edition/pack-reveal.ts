import type { TierId } from "../gacha/prizes"
import { openResultSheet, type ResultCard } from "./machine"
import type { PackSpeaker } from "./pack-opening/audio-context"
import type { BackGuard } from "./pack-opening/back-guard"
import { openSheet, type Sheet } from "./sheet"

export type PackCard = ResultCard | { content: HTMLElement; title: HTMLHeadingElement | null }
export type PackResult = { tier: TierId | null; renderCard: () => PackCard }
export type PackDraw = Readonly<{
  id: string
  result: Promise<PackResult | null>
  origin?: HTMLElement
  flyFromOrigin?: boolean
  fromLight?: boolean
  waiting?: PackWait
}>
export type PackExit = "closed" | "failed" | "unread"
export type PackWait = { since: number; skipped: boolean }

export type PackReveal = {
  close(): void
  dispose(): void
  unread(value: boolean): void
}

export function presentPackReveal(
  draw: PackDraw,
  {
    isCurrent,
    focusControl,
    onFallback,
    onExit,
    onResultShown,
    onResultClose,
    speaker,
    back,
  }: {
    isCurrent: () => boolean
    focusControl?: (control: HTMLElement) => void
    onFallback?: () => void
    /** Ends the presentation if the buyer never saw the result. */
    onExit: (waiting?: PackWait) => void
    onResultShown?: () => void
    onResultClose: () => void
    speaker: PackSpeaker
    /** Without it, any Back ends the opening. */
    back?: BackGuard
  },
): PackReveal {
  const scope = new AbortController()
  const { signal } = scope
  let ended = false
  let shown = false
  let sheet: Sheet | undefined
  let waiting: PackWait | undefined
  let unread = false
  let updateUnread: ((value: boolean) => void) | undefined

  function end() {
    if (ended) return
    ended = true
    back?.release()
    if (!shown) onExit(waiting)
  }
  function finish(dispose: boolean) {
    scope.abort()
    if (!openingStarted) speaker.rest()
    if (dispose) sheet?.dispose()
    else sheet?.close()
    end()
  }
  const dispose = () => finish(true)
  let openingStarted = false
  window.addEventListener("pagehide", dispose, { signal })
  window.addEventListener(
    "popstate",
    () => {
      if (!back?.moved() || !isCurrent()) dispose()
    },
    { signal },
  )

  function waitUntilVisible() {
    if (!document.hidden || signal.aborted) return
    return new Promise<void>((resolve) => {
      function change() {
        if (document.hidden && !signal.aborted) return
        document.removeEventListener("visibilitychange", change)
        signal.removeEventListener("abort", change)
        resolve()
      }
      document.addEventListener("visibilitychange", change)
      signal.addEventListener("abort", change, { once: true })
    })
  }

  function show(card: PackCard) {
    if (signal.aborted || !isCurrent()) return
    // The result takes no press yet, so none can meet the step back.
    back?.release()
    if (card.title) {
      card.title.tabIndex = -1
      card.title.dataset.packResultHeading = ""
    }
    function onClose() {
      if (signal.aborted) return
      if (isCurrent()) onResultClose()
      finish(true)
    }
    sheet =
      "name" in card
        ? openResultSheet(card, { entrance: "media", fullHeight: true, onClose })
        : openSheet("Your coin", card.content, { entrance: "media", onClose })
    return sheet
  }

  const confirmed = draw.result.then(
    (value) => (!signal.aborted && isCurrent() ? value : null),
    () => null,
  )
  void import("./pack-opening/opening")
    .then(
      async ({ playOpening }) => {
        if (signal.aborted || !isCurrent()) return
        openingStarted = true
        back?.hold()
        const opening = playOpening(draw.id, confirmed, show, signal, isCurrent, speaker, {
          origin: draw.origin,
          focusControl,
          flyFromOrigin: draw.flyFromOrigin,
          fromLight: draw.fromLight,
          waiting: draw.waiting,
          onExit(exit, wait) {
            if (exit === "closed") waiting = wait
          },
        })
        updateUnread = opening.unread
        updateUnread(unread)
        await opening.done
      },
      async () => {
        if (signal.aborted || !isCurrent()) return
        onFallback?.()
        const value = await confirmed
        if (value) await waitUntilVisible()
        if (value && !signal.aborted && isCurrent()) {
          const card = value.renderCard()
          show(card)
          card.title?.focus({ preventScroll: true })
        }
      },
    )
    .catch(reportError)
    .finally(async () => {
      if (!openingStarted) speaker.rest()
      if (sheet?.isOpen) await waitUntilVisible()
      if (!signal.aborted && !document.hidden && isCurrent() && sheet?.isOpen) {
        shown = true
        onResultShown?.()
      }
      end()
    })

  return {
    close: () => finish(false),
    dispose,
    unread(value) {
      unread = value
      updateUnread?.(value)
    },
  }
}
