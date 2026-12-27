import type { ShownDrawAmounts } from "../gacha/draw-wallet-ui"
import {
  accountAtDrawPress,
  discardLinkedDraw,
  drawAccountKey,
  drawIntentKey,
  tabAccountKey,
  type DrawAccount,
  type drawTab,
  type LinkedDraw,
} from "./draw-intent"
import { packSpeaker, type PackSpeaker } from "./pack-opening/audio-context"

let primed: PackSpeaker | undefined
let expiry: ReturnType<typeof setTimeout> | undefined

export function takeLinkedDrawAudio() {
  clearTimeout(expiry)
  const speaker = primed
  primed = undefined
  return speaker
}

export function restLinkedDrawAudio() {
  takeLinkedDrawAudio()?.rest()
}

export function clearLinkedDrawIntent() {
  discardLinkedDraw()
  restLinkedDrawAudio()
}

export function primeLinkedDrawAudio() {
  primed ??= packSpeaker()
  primed.activate()
  clearTimeout(expiry)
  expiry = setTimeout(restLinkedDrawAudio, 30_000)
}

// The head and the wallet shell share the same listener.
export const drawIntentSettings = {
  key: drawIntentKey,
  accountKey: drawAccountKey,
  tabAccountKey,
  accountAtDrawPress,
}

export function installFreeDrawIntent(
  { key, accountKey, tabAccountKey, accountAtDrawPress }: typeof drawIntentSettings,
  readAccount?: () => DrawAccount | null | undefined,
  readAmounts?: (button: Element) => ShownDrawAmounts | undefined,
) {
  const doc = document as ReturnType<typeof drawTab>
  if (readAccount) doc.linkedDrawAccount = readAccount
  if (readAmounts) doc.linkedDrawAmounts = readAmounts
  if (doc.stopFreeDraw) return doc.stopFreeDraw
  const life = new AbortController()
  const forget = () => {
    delete doc.linkedDraw
    try {
      sessionStorage.removeItem(key)
    } catch {}
  }
  const discard = (id = doc.linkedDraw?.id) => {
    if (id && doc.linkedDraw?.id === id) forget()
  }
  const readTabAccount = (): DrawAccount | null | undefined => {
    if (doc.tabAccount !== undefined) return doc.tabAccount
    try {
      const saved: DrawAccount | null = JSON.parse(sessionStorage.getItem(tabAccountKey) ?? "null")
      if (
        (typeof saved?.user === "string" || saved?.user === null) &&
        (typeof saved.address === "string" || saved.address === null)
      )
        return saved
    } catch {}
  }
  const controlOf = (event: Event) =>
    event.target instanceof Element &&
    event.target.closest("a[data-free-draw][href], #m-action > button, #draw-bar > button")
  const pressAccount = () => {
    const live = doc.linkedDrawAccount?.()
    const account = live === undefined ? readTabAccount() : live
    return account ? { ...account } : undefined
  }
  type Press = { control: Element; account?: DrawAccount }
  let pointerPress: Press | undefined
  let spacePress: Press | undefined
  let enterPress: Press | undefined
  const drawActivation: NonNullable<typeof doc.drawActivation> = (event, account) => {
    const control = controlOf(event)
    let before: DrawAccount | undefined
    if (event.detail > 0) {
      if (pointerPress?.control === control) before = pointerPress.account
      pointerPress = undefined
    } else {
      const pressed =
        enterPress?.control === control
          ? enterPress
          : spacePress?.control === control
            ? spacePress
            : undefined
      if (enterPress?.control === control) enterPress = undefined
      before = pressed ? pressed.account : pressAccount()
    }
    if (!before || account === undefined) return "confirm"
    if (
      (before.user !== null && before.user !== account?.user) ||
      (before.address && before.address !== account?.address)
    )
      return "cancel"
    return before.user && before.address ? "draw" : "confirm"
  }
  doc.drawActivation = drawActivation

  let handled: MouseEvent | undefined
  const requestDraw = (event: MouseEvent) => {
    if (event === handled) return
    const link =
      event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]")
    if (
      !link ||
      link.target ||
      link.hasAttribute("download") ||
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const draws = link.hasAttribute("data-free-draw")
    if (draws && !doc.linkedDrawAccount && /^\/market\/?$/.test(location.pathname)) return
    handled = event
    // An earlier document of this tab can have left its press in storage. Only the last link pressed counts.
    forget()
    if (!draws) return
    try {
      const destination = new URL(link.href)
      if (destination.origin !== location.origin || destination.pathname !== "/") return
      const live = doc.linkedDrawAccount?.()
      const hint = document.documentElement.dataset.sessionHint
      if (!doc.linkedDrawAccount && hint !== "in" && /^\/profile\/?$/.test(location.pathname))
        return
      const guestBeforeShell =
        !doc.linkedDrawAccount &&
        (hint === "out" ||
          (hint !== "in" && !Object.keys(localStorage).some((key) => key.startsWith("privy:"))))
      const tabAccount = readTabAccount()
      const account = accountAtDrawPress(
        live,
        live === undefined ? localStorage.getItem(accountKey) : null,
        guestBeforeShell,
        tabAccount,
      )
      const activation = drawActivation(event, account)
      if (activation === "cancel") {
        event.preventDefault()
        return
      }
      const intent: LinkedDraw = {
        id: crypto.randomUUID(),
        at: Date.now(),
        account: account ?? null,
        tabAccount,
        ...(account === undefined && { noticeOnly: true }),
        shown: activation === "draw" ? doc.linkedDrawAmounts?.(link) : undefined,
        source: location.href,
        target: destination.href,
        route: "document",
        pointer: event.detail > 0,
      }
      sessionStorage.setItem(key, JSON.stringify(intent))
      doc.linkedDraw = intent
      document.dispatchEvent(new Event("luster-draw-intent"))
      // After every other listener, also when one of them stopped the click on its way.
      setTimeout(() => {
        if (event.defaultPrevented && doc.routedDrawClick !== event) discard(intent.id)
        if (doc.routedDrawClick === event) delete doc.routedDrawClick
      })
    } catch {}
  }
  const capture = { capture: true, signal: life.signal }
  const { signal } = life
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary) return
      const control = event.button === 0 && controlOf(event)
      pointerPress = control ? { control, account: pressAccount() } : undefined
    },
    capture,
  )
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.isPrimary) pointerPress = undefined
    },
    capture,
  )
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== " " && event.key !== "Enter") return
      const control = controlOf(event)
      if (!(control instanceof HTMLButtonElement)) return
      if (event.key === "Enter") {
        if (spacePress?.control !== control) return
        const entered = { control, account: pressAccount() }
        enterPress = entered
        setTimeout(() => {
          if (enterPress === entered) enterPress = undefined
        })
        return
      }
      if (!event.repeat) spacePress = { control, account: pressAccount() }
      else if (spacePress?.control !== control) spacePress = { control }
    },
    capture,
  )
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.key !== " " || !spacePress) return
      const released = spacePress
      setTimeout(() => {
        if (spacePress === released) spacePress = undefined
      })
    },
    capture,
  )
  window.addEventListener(
    "blur",
    (event) => {
      if (event.target === window || event.target === spacePress?.control) spacePress = undefined
    },
    capture,
  )
  window.addEventListener(
    "pagehide",
    () => {
      pointerPress = undefined
      spacePress = undefined
      enterPress = undefined
    },
    { signal },
  )
  let navigation: { id: string; stateReplaced: boolean } | undefined
  // React stops a click at document while it is still hydrating the link, so this has to come before React.
  window.addEventListener("click", requestDraw, capture)
  // React can also finish hydrating inside a click and install this only after the click has passed window.
  doc.addEventListener("click", requestDraw, { signal })
  doc.addEventListener(
    "luster-route",
    () => {
      const pending = doc.linkedDraw
      if (pending && location.href !== pending.source && location.href !== pending.target) discard()
    },
    { signal },
  )
  window.addEventListener("popstate", () => discard(), { signal })
  window.navigation?.addEventListener(
    "navigate",
    (event) => {
      const pending = doc.linkedDraw
      if (!pending) return
      const destination = event.destination.url
      if (
        event.navigationType === "replace" &&
        event.destination.sameDocument &&
        (destination === pending.source || destination === pending.target)
      ) {
        if (navigation?.id === pending.id) navigation.stateReplaced = true
        return
      }
      if (event.navigationType !== "push" || destination !== pending.target) return discard()
      const moving = { id: pending.id, stateReplaced: false }
      navigation = moving
      event.signal.addEventListener(
        "abort",
        () =>
          queueMicrotask(() => {
            if (navigation === moving && !moving.stateReplaced) discard(pending.id)
          }),
        { once: true, signal },
      )
    },
    { signal },
  )
  doc.stopFreeDraw = () => {
    life.abort()
    delete doc.drawActivation
    delete doc.linkedDrawAccount
    delete doc.linkedDrawAmounts
    delete doc.stopFreeDraw
  }
  return doc.stopFreeDraw
}

export const freeDrawIntentScript = `(${installFreeDrawIntent.toString()})({key:${JSON.stringify(drawIntentKey)},accountKey:${JSON.stringify(drawAccountKey)},tabAccountKey:${JSON.stringify(tabAccountKey)},accountAtDrawPress:(${accountAtDrawPress.toString()})});`
