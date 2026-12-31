import type { ShownDrawAmounts } from "../gacha/draw-wallet-ui"
import {
  accountAtDrawPress,
  discardLinkedDraw,
  drawAccountKey,
  drawIntentKey,
  forgetDrawRecord,
  tabAccountKey,
  type DrawAccount,
  type drawTab,
  type LinkedDraw,
} from "./draw-intent"
import { packSpeaker, type PackSpeaker } from "./pack-opening/audio-context"

let primed: PackSpeaker | undefined
let expiry: ReturnType<typeof setTimeout> | undefined

export type ObservedDrawAccount =
  | DrawAccount
  | { user: string; address: undefined }
  | null
  | undefined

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
  forgetDrawRecord,
}

export function installFreeDrawIntent(
  {
    key,
    accountKey,
    tabAccountKey,
    accountAtDrawPress,
    forgetDrawRecord,
  }: typeof drawIntentSettings,
  readAccount?: () => DrawAccount | null | undefined,
  readAmounts?: (button: Element) => ShownDrawAmounts | undefined,
) {
  const doc = document as ReturnType<typeof drawTab>
  if (readAccount) doc.linkedDrawAccount = readAccount
  if (readAmounts) doc.linkedDrawAmounts = readAmounts
  if (doc.stopFreeDraw) return doc.stopFreeDraw
  const life = new AbortController()
  const forget = () => forgetDrawRecord(doc, key)
  const cancel = () => {
    forget()
    doc.dispatchEvent(new Event("luster-draw-cancel"))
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
    event.target.closest(
      'a[data-free-draw][href], #m-action > button, #draw-bar > button, button[aria-describedby="result-draw-cost"]',
    )
  const readSharedAccount = () => {
    try {
      return accountAtDrawPress(undefined, localStorage.getItem(accountKey), false) ?? null
    } catch {
      return null
    }
  }
  const readLinkAccount = (
    live: DrawAccount | null | undefined,
    tab: DrawAccount | null | undefined,
  ) => {
    const hint = document.documentElement.dataset.sessionHint
    const guest =
      !doc.linkedDrawAccount &&
      (hint === "out" ||
        (hint !== "in" && !Object.keys(localStorage).some((key) => key.startsWith("privy:"))))
    return accountAtDrawPress(
      live,
      live === undefined ? localStorage.getItem(accountKey) : null,
      guest,
      tab,
    )
  }
  type Input = "pointer" | "Enter" | " "
  type Press = {
    control: Element
    account?: DrawAccount
    shared?: DrawAccount | null
    resolvedLinkBuyer?: boolean
    mayDraw: boolean
    cancelled?: boolean
  }
  const pressAt = (control: Element): Press => {
    if (
      control.hasAttribute("aria-disabled") &&
      control.matches(
        '#m-action > button[aria-disabled="true"], #draw-bar > button[aria-disabled="true"]',
      )
    )
      return { control, mayDraw: false, cancelled: true }
    const live = doc.linkedDrawAccount?.()
    const local = live === undefined ? readTabAccount() : live
    const earlyLink = live === undefined && control.hasAttribute("data-free-draw")
    let resolved = local
    if (earlyLink) {
      resolved = undefined
      try {
        resolved = readLinkAccount(live, local)
      } catch {}
    }
    const account = resolved === null || (local?.address && resolved) ? resolved : local
    const press = {
      control,
      account: account ? { ...account } : undefined,
      mayDraw:
        !!local?.user &&
        !!local.address &&
        local.user === resolved?.user &&
        local.address === resolved.address,
      resolvedLinkBuyer: earlyLink && !!resolved?.address,
    }
    if (local === null || local?.address) return press
    const shared = readSharedAccount()
    if (shared && (!local || local.user === shared.user)) return { ...press, shared }
    if (local === undefined && !doc.linkedDrawAccount) return { ...press, shared }
    return press
  }
  const observeBuyer = (press: Press, account: ObservedDrawAccount) => {
    if (press.cancelled || account === undefined) return
    const before = press.account
    const address = account === null ? null : account.address
    const shared = press.shared
    if (
      (before?.user != null && before.user !== account?.user) ||
      (before?.address && address !== undefined && before.address !== address) ||
      (shared &&
        (account === null ||
          (shared.user !== null && shared.user !== account.user) ||
          (address && shared.address !== address)))
    ) {
      press.cancelled = true
    } else if (account) {
      press.account = {
        user: before?.user ?? account.user,
        address: before?.address ?? account.address ?? null,
      }
    }
  }
  const presses: Partial<Record<Input, Press>> = {}
  doc.addEventListener(
    "luster-draw-account",
    (event) => {
      const account = (event as CustomEvent<ObservedDrawAccount>).detail
      for (const press of Object.values(presses)) if (press) observeBuyer(press, account)
    },
    { signal: life.signal },
  )
  const expire = (input: Input) => {
    const press = presses[input]
    setTimeout(() => {
      if (presses[input] === press) delete presses[input]
    })
  }
  const drawActivation: NonNullable<typeof doc.drawActivation> = (event, account) => {
    const control = controlOf(event)
    const input = event.detail > 0 ? "pointer" : presses.Enter?.control === control ? "Enter" : " "
    const press = presses[input]
    if (input === "pointer" || press?.control === control) delete presses[input]
    if (!press || press.control !== control) return "confirm"
    if (press.resolvedLinkBuyer && account === undefined) return "cancel"
    if (press.shared !== undefined) {
      const shared = readSharedAccount()
      if (press.shared?.user !== shared?.user || press.shared?.address !== shared?.address)
        return "cancel"
    }
    observeBuyer(press, account)
    if (press.cancelled) return "cancel"
    return account && press.mayDraw ? "draw" : "confirm"
  }
  doc.drawActivation = drawActivation

  let handled: MouseEvent | undefined
  const requestDraw = (event: MouseEvent, atDocument = false) => {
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
    if (draws && !doc.linkedDrawAccount && /^\/market\/?$/.test(location.pathname)) {
      if (atDocument && event.isTrusted && document.documentElement.dataset.sessionHint === "in")
        recordDraw(event, link, false)
      return
    }
    handled = event
    // An earlier document of this tab can have left its press in storage. Only the last link pressed counts.
    if (!draws) return cancel()
    recordDraw(event, link)
  }
  const recordDraw = (event: MouseEvent, link: HTMLAnchorElement, readShown = true) => {
    forget()
    try {
      const destination = new URL(link.href)
      if (destination.origin !== location.origin || destination.pathname !== "/") return
      const live = doc.linkedDrawAccount?.()
      const hint = document.documentElement.dataset.sessionHint
      if (!doc.linkedDrawAccount && hint !== "in" && /^\/profile\/?$/.test(location.pathname))
        return
      const tabAccount = readTabAccount()
      const account = readLinkAccount(live, tabAccount)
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
        shown: readShown && activation === "draw" ? doc.linkedDrawAmounts?.(link) : undefined,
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
      presses.pointer = control ? pressAt(control) : undefined
    },
    capture,
  )
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.isPrimary) delete presses.pointer
    },
    capture,
  )
  window.addEventListener(
    "keydown",
    (event) => {
      const { key, repeat } = event
      if (key !== "Enter" && key !== " ") return
      const control = controlOf(event)
      if (!control || (key === " " && !(control instanceof HTMLButtonElement))) return
      if (repeat) {
        if (key === "Enter") event.preventDefault()
        return
      }
      presses[key] = pressAt(control)
      if (key === "Enter") expire(key)
    },
    capture,
  )
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.key === " ") expire(" ")
    },
    capture,
  )
  const clear = (event: Event) => {
    for (const input of ["pointer", "Enter", " "] as const)
      if (
        event.type === "pagehide" ||
        event.target === window ||
        (input !== "pointer" && event.target === presses[input]?.control)
      )
        delete presses[input]
  }
  window.addEventListener("blur", clear, capture)
  window.addEventListener("pagehide", clear, { signal })
  let navigation: { id: string; stateReplaced: boolean } | undefined
  // React stops a click at document while it is still hydrating the link, so this has to come before React.
  window.addEventListener("click", requestDraw, capture)
  // React can also finish hydrating inside a click and install this only after the click has passed window.
  doc.addEventListener("click", (event) => requestDraw(event, true), { signal })
  doc.addEventListener(
    "luster-route",
    () => {
      const pending = doc.linkedDraw
      if (pending && location.href !== pending.source && location.href !== pending.target) discard()
    },
    { signal },
  )
  window.addEventListener("popstate", cancel, { signal })
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted) cancel()
    },
    { signal },
  )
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

export const freeDrawIntentScript = `(${installFreeDrawIntent.toString()})({key:${JSON.stringify(drawIntentKey)},accountKey:${JSON.stringify(drawAccountKey)},tabAccountKey:${JSON.stringify(tabAccountKey)},accountAtDrawPress:(${accountAtDrawPress.toString()}),forgetDrawRecord:(${forgetDrawRecord.toString()})});`
