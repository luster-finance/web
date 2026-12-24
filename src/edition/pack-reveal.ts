import type { TierId } from "../gacha/prizes"
import { openResultSheet, type ResultCard } from "./machine"
import type { PackSpeaker } from "./pack-opening/audio-context"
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

export function tellAfterPackExit({ failed, reason }: { failed: boolean; reason?: PackExit }) {
  return failed || reason === "failed" || reason === "unread"
}

export type PackReveal = {
  close(): void
  dispose(): void
  unread(value: boolean): void
}

export function presentPackReveal(
  draw: PackDraw,
  {
    isCurrent,
    onFallback,
    onOpeningDone,
    onResultShown,
    onResultClose,
    speaker,
  }: {
    isCurrent: () => boolean
    onFallback?: () => void
    /** `withoutResult` when the buyer closed the pack, or no result came. */
    onOpeningDone: (withoutResult: boolean, reason?: PackExit, waiting?: PackWait) => void
    onResultShown?: () => void
    onResultClose: () => void
    speaker: PackSpeaker
  },
): PackReveal {
  const scope = new AbortController()
  const { signal } = scope
  let playing = true
  let sheet: Sheet | undefined
  let result: PackResult | undefined
  let reason: PackExit | undefined
  let waiting: PackWait | undefined
  let unread = false
  let updateUnread: ((value: boolean) => void) | undefined

  function done(withoutResult = false) {
    if (!playing) return
    playing = false
    onOpeningDone(withoutResult, reason, waiting)
  }
  function finish(dispose: boolean) {
    scope.abort()
    if (!openingStarted) speaker.rest()
    if (dispose) sheet?.dispose()
    else sheet?.close()
    done()
  }
  const dispose = () => finish(true)
  let openingStarted = false
  window.addEventListener("pagehide", dispose, { signal })
  window.addEventListener("popstate", dispose, { signal })

  function show(card: PackCard) {
    if (signal.aborted || !isCurrent()) return
    if (card.title) {
      card.title.tabIndex = -1
      card.title.dataset.packResultHeading = ""
    }
    function onClose() {
      if (!signal.aborted && isCurrent()) onResultClose()
    }
    sheet =
      "name" in card
        ? openResultSheet(card, { entrance: "media", fullHeight: true, onClose })
        : openSheet("Your coin", card.content, { entrance: "media", onClose })
    return sheet
  }

  const confirmed = draw.result.then(
    (value) => {
      if (!signal.aborted && isCurrent() && value) result = value
      return result ?? null
    },
    () => null,
  )
  void import("./pack-opening/opening")
    .then(
      async ({ playOpening }) => {
        if (signal.aborted || !isCurrent()) return
        openingStarted = true
        const opening = playOpening(draw.id, confirmed, show, signal, isCurrent, speaker, {
          origin: draw.origin,
          flyFromOrigin: draw.flyFromOrigin,
          fromLight: draw.fromLight,
          waiting: draw.waiting,
          onExit(exit, wait) {
            reason = exit
            waiting = wait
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
        if (value && !signal.aborted && isCurrent()) {
          const card = value.renderCard()
          show(card)
          card.title?.focus({ preventScroll: true })
        }
      },
    )
    .finally(() => {
      if (!openingStarted) speaker.rest()
      if (!signal.aborted && isCurrent() && sheet?.isOpen) onResultShown?.()
      done(!signal.aborted && !sheet)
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
