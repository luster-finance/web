import type { TierId } from "../gacha/prizes"
import { openResultSheet, type ResultCard } from "./machine"
import { openSheet, type Sheet } from "./sheet"

export type PackCard = ResultCard | { content: HTMLElement; title: HTMLHeadingElement | null }
export type PackResult = { tier: TierId | null; renderCard: () => PackCard }
export type PackDraw = Readonly<{ id: string; result: Promise<PackResult | null> }>

export type PackReveal = {
  readonly playing: boolean
  close(): void
  dispose(): void
  refresh(): void
  suspend(): () => void
}

export function presentPackReveal(
  draw: PackDraw,
  {
    isCurrent,
    onOpeningDone,
    onResultClose,
  }: {
    isCurrent: () => boolean
    onOpeningDone: (failed: boolean) => void
    onResultClose: () => void
  },
): PackReveal {
  const scope = new AbortController()
  const { signal } = scope
  let playing = true
  let sheet: Sheet | undefined
  let result: PackResult | undefined
  let suspended = false
  let refreshPending = false
  let opening: { setSuspended(value: boolean): void } | undefined

  function done(failed = false) {
    if (!playing) return
    playing = false
    onOpeningDone(failed)
  }
  function finish(dispose: boolean) {
    scope.abort()
    if (dispose) sheet?.dispose()
    else sheet?.close()
    done()
  }
  const dispose = () => finish(true)
  window.addEventListener("pagehide", dispose, { signal })
  window.addEventListener("popstate", dispose, { signal })

  function show(card: PackCard) {
    if (signal.aborted || !isCurrent()) return
    if (card.title) {
      card.title.tabIndex = -1
      card.title.dataset.packResultHeading = ""
    }
    if (refreshPending) refreshProof(card.content)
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
        const instance = playOpening(draw.id, confirmed, show, signal, isCurrent)
        opening = instance
        instance.setSuspended(suspended)
        await instance.finished
      },
      async () => {
        const value = await confirmed
        if (value) {
          const card = value.renderCard()
          show(card)
          card.title?.focus({ preventScroll: true })
        }
      },
    )
    .finally(() => done(!signal.aborted && !result))

  function refreshProof(card: HTMLElement) {
    const current = card.querySelector<HTMLDetailsElement>("details.proof")
    const next = result?.renderCard().content.querySelector<HTMLDetailsElement>("details.proof")
    if (!current || !next) return
    next.open = current.open
    const focus = current.contains(document.activeElement)
    current.replaceWith(next)
    if (focus) next.querySelector("summary")?.focus({ preventScroll: true })
  }

  return {
    get playing() {
      return playing
    },
    close: () => finish(false),
    dispose,
    suspend() {
      suspended = true
      opening?.setSuspended(true)
      return () => {
        suspended = false
        opening?.setSuspended(false)
      }
    },
    refresh() {
      if (!isCurrent()) return
      if (sheet?.isOpen) refreshProof(sheet.body)
      else refreshPending = true
    },
  }
}
