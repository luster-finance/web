import type { ShownDrawAmounts } from "../gacha/draw-wallet-ui"

export const drawIntentKey = "luster-open-free"
export const drawAccountKey = "luster-draw-account"
/** The account of this tab's last complete session, in sessionStorage. */
export const tabAccountKey = "luster-tab-account"
// Tabs of another version share this list and its lock, so its name and its shape must stay as they are.
const usedIntentsKey = "luster-used-draw-intents"
const intentsCheckedKey = "luster-draw-intents-checked-at"
/** Runs in the head of every document. A press belongs to the page its link opens, and any other page ends it. */
export const drawIntentPageScript = `try{const key=${JSON.stringify(drawIntentKey)};const press=sessionStorage.getItem(key);if(press&&JSON.parse(press)?.target!==location.href)(${forgetDrawRecord.toString()})(document,key)}catch{}`
export const drawInteractiveWaitMs = 5 * 60_000

export type DrawAccount = { user: string | null; address: string | null }
type DrawActivation = "draw" | "confirm" | "cancel"
export type DrawPress = {
  at: number
  account: DrawAccount | null
  /** The tab's last complete session. Null means signed out, and undefined that there was none. */
  tabAccount?: DrawAccount | null
  shown?: ShownDrawAmounts
}
export type LinkedDraw = DrawPress & {
  id: string
  source: string
  target: string
  route: "client" | "document"
  noticeOnly?: true
  /** Whether a pointer pressed the link, which the next page cannot see. */
  pointer?: boolean
}
type UsedPress = [id: string, deadline: number]
type Tab = Document & {
  drawActivation?: (event: MouseEvent, account: DrawAccount | null | undefined) => DrawActivation
  linkedDrawAccount?: () => DrawAccount | null | undefined
  linkedDrawAmounts?: (button: Element) => ShownDrawAmounts | undefined
  /** The last complete session of this document. */
  tabAccount?: DrawAccount | null
  linkedDraw?: LinkedDraw
  /** The router's current Draw-link transition can outlive the press that opened it. */
  drawLinkNavigation?: Pick<LinkedDraw, "source" | "target">
  linkedDrawOpening?: { press: LinkedDraw; path: "/market" }
  routedDrawClick?: MouseEvent
  stopFreeDraw?: () => void
}
export const drawTab = () => document as Tab

export function forgetDrawRecord(tab: Tab, key: string) {
  delete tab.linkedDraw
  delete tab.linkedDrawOpening
  try {
    sessionStorage.removeItem(key)
  } catch {}
}

export function drawDeadline(press: DrawPress, connectionMs = 0) {
  return press.at + (press.account === null ? drawInteractiveWaitMs : 30_000 + connectionMs)
}

export function pressIsCurrent(press: DrawPress, now = Date.now(), connectionMs = 0) {
  return press.at <= now && now < drawDeadline(press, connectionMs)
}

export function sameDrawAccount(expected: DrawAccount, actual: DrawAccount | null) {
  return actual !== null && expected.user === actual.user && expected.address === actual.address
}

/** `user` is undefined for a visitor. */
export function sameTabUser({ tabAccount }: DrawPress, user: string | null | undefined) {
  return tabAccount === undefined || tabAccount?.user === user
}

export function bindFirstDrawWallet(press: DrawPress | undefined, account: DrawAccount | null) {
  if (!account?.address || press?.account?.address !== null || press.account.user !== account.user)
    return false
  press.account = account
  return true
}

/** A complete live session wins. During startup, the last complete account supplies the press's identity. */
export function accountAtDrawPress(
  live: DrawAccount | null | undefined,
  saved: string | null,
  guestBeforeShell: boolean,
  tabAccount?: DrawAccount | null,
): DrawAccount | null | undefined {
  if (live !== undefined) return live
  try {
    if (saved) {
      const account: DrawAccount | null = JSON.parse(saved)
      if (
        account &&
        typeof account.address === "string" &&
        account.address &&
        (typeof account.user === "string" || account.user === null)
      )
        return tabAccount === undefined || tabAccount?.user === account.user ? account : tabAccount
    }
  } catch {}
  if (guestBeforeShell) return null
}

export function rememberDrawAccount(
  account: DrawAccount | null,
  storage?: Pick<Storage, "setItem" | "removeItem">,
) {
  try {
    const target = storage ?? localStorage
    if (account) target.setItem(drawAccountKey, JSON.stringify(account))
    else target.removeItem(drawAccountKey)
  } catch {}
}

/** Only a signed-in account is stored. */
export function rememberTabAccount(account: DrawAccount | null) {
  drawTab().tabAccount = account
  try {
    if (account) sessionStorage.setItem(tabAccountKey, JSON.stringify(account))
    else sessionStorage.removeItem(tabAccountKey)
  } catch {}
}

export function discardLinkedDraw(which: "all" | "signedIn" = "all") {
  const tab = drawTab()
  try {
    const pending = tab.linkedDraw ?? JSON.parse(sessionStorage.getItem(drawIntentKey) ?? "null")
    if (!pending || (which === "signedIn" && !pending.account)) return false
    forgetDrawRecord(tab, drawIntentKey)
    return true
  } catch {}
  return false
}

export function rememberLinkedDrawWallet(account: DrawAccount) {
  const tab = drawTab()
  try {
    const pending: LinkedDraw | undefined =
      tab.linkedDraw ?? JSON.parse(sessionStorage.getItem(drawIntentKey) ?? "null")
    if (bindFirstDrawWallet(pending, account))
      sessionStorage.setItem(drawIntentKey, JSON.stringify(pending))
  } catch {
    discardLinkedDraw()
  }
}

/** Route the press on the same document. An opening can show a different page from the current history entry. */
export function routeLinkedDraw(
  event: MouseEvent,
  target: string,
  route?: Pick<LinkedDraw, "source" | "target"> | { opening: "/market" },
) {
  const tab = drawTab()
  const pending = tab.linkedDraw
  if (!pending || pending.target !== target) return
  pending.route = "client"
  if (route && "opening" in route) tab.linkedDrawOpening = { press: pending, path: route.opening }
  else if (route) Object.assign(pending, route)
  try {
    sessionStorage.setItem(drawIntentKey, JSON.stringify(pending))
    tab.routedDrawClick = event
    return { source: pending.source, target: pending.target }
  } catch {
    discardLinkedDraw()
  }
}

/** A document load needs the source that actually sent it. A router commit has the press in this document. */
export function takeLinkedDraw(): LinkedDraw | undefined {
  const tab = drawTab()
  const current = tab.linkedDraw
  try {
    const raw = sessionStorage.getItem(drawIntentKey)
    if (!raw) return
    const intent: LinkedDraw | null = JSON.parse(raw)
    if (
      !intent ||
      typeof intent.id !== "string" ||
      !intent.id ||
      !Number.isSafeInteger(intent.at) ||
      intent.at > Date.now() ||
      intent.target !== location.href ||
      (intent.route !== "client" && intent.route !== "document") ||
      (intent.account !== null &&
        (!intent.account ||
          (intent.account.address !== null &&
            (!intent.account.address || typeof intent.account.address !== "string")) ||
          (intent.account.address === null && !intent.account.user) ||
          (typeof intent.account.user !== "string" && intent.account.user !== null)))
    )
      return
    const source = new URL(intent.source)
    const opening = tab.linkedDrawOpening
    if (
      opening &&
      opening.press === current &&
      current?.id === intent.id &&
      intent.route === "client"
    ) {
      source.pathname = opening.path
      source.hash = ""
    }
    if (
      source.origin !== location.origin ||
      !/^\/(?:profile|market|coins\/\d{1,3})\/?$/.test(source.pathname)
    )
      return
    if (current?.id === intent.id) return { ...intent, source: source.href }
    if (intent.route !== "document") return
    source.hash = ""
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined
    if (navigation?.type === "navigate" && source.href === document.referrer)
      // This document did not show the amounts beside that press, so the wallet confirms them.
      return { ...intent, shown: undefined }
  } catch {
    // Storage and referrer can be unavailable. The draw button is still usable.
  } finally {
    forgetDrawRecord(tab, drawIntentKey)
  }
}

function isUsedPress(value: unknown): value is UsedPress {
  return Array.isArray(value) && typeof value[0] === "string" && Number.isFinite(value[1])
}

function readUsedPresses(raw: string | null): { presses: UsedPress[]; readable: boolean } {
  if (raw === null) return { presses: [], readable: true }
  try {
    const saved: unknown = JSON.parse(raw)
    if (Array.isArray(saved)) {
      const presses = saved.filter(isUsedPress)
      return { presses, readable: presses.length === saved.length }
    }
  } catch {}
  return { presses: [], readable: false }
}

/** Duplicate tabs have separate pending storage but must agree which press was used. */
export async function claimLinkedDraw(intent: LinkedDraw) {
  try {
    return await navigator.locks.request(usedIntentsKey, () => {
      const now = Date.now()
      if (!pressIsCurrent(intent, now)) return false
      // Once a deadline has passed in this store, a reset device clock cannot make it live again.
      const checkedAt = Number(localStorage.getItem(intentsCheckedKey))
      if (Number.isSafeInteger(checkedAt) && now < checkedAt) return false
      const { presses, readable } = readUsedPresses(localStorage.getItem(usedIntentsKey))
      const live = presses.filter(([, until]) => until > now)
      if (live.some(([id]) => id === intent.id)) return false
      live.push([intent.id, drawDeadline(intent)])
      // The time goes first: without it, a press dropped from the list could be used again.
      localStorage.setItem(intentsCheckedKey, String(now))
      localStorage.setItem(usedIntentsKey, JSON.stringify(live))
      // An unreadable list may have held this press. It ends here, and the list is whole for the next one.
      return readable
    })
  } catch {
    return false
  }
}
