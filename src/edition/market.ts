// Market: the draw panel, the prize pool and recent pulls. The page itself is server-rendered
// (src/market-page.tsx); this module fills its placeholders and runs the purchase of one draw.
//   src/gacha/purchase.ts        when to read, when the wallet may open, and what each answer means
//   src/gacha/purchase-chain.ts  the quote, the one signature and the finalized result, through the contracts SDK
//   src/edition/purchase-panel.ts  the button, its text and the network cost
import { emit, receipt } from "../analytics/browser"
import { clusters } from "../clusters"
import type { BlockCheck } from "../gacha/block-check"
import { drawPrice } from "../gacha/draw-price"
import type { ShownDrawAmounts } from "../gacha/draw-wallet-ui"
import { percent, poolOdds, prizeOf } from "../gacha/prizes.ts"
import { purchaseFlow, type DrawShortfall } from "../gacha/purchase"
import { hasUnopenedPurchases, type SavedPurchase } from "../gacha/purchase-record"
import { initialPurchase, type PurchaseState } from "../gacha/purchase-view"
import { displayYen as yen, setText } from "../i18n/browser"
import { noPress, pressedMenu } from "../menu-press"
import { showWalletConnectionFailure } from "../operation-notice"
import {
  onSession,
  reconnectWallet,
  session,
  sessionRestorationUnresolved,
  signIn,
  type LoginAccount,
} from "../privy.ts"
import { showToast } from "../toast"
import { h, loads } from "../ui.ts"
import {
  events,
  IndexError,
  inventory,
  indexPoll,
  invalidateEvents,
  latestPool,
  latestPulls,
} from "../v3/api.ts"
import { availableIn, indexedPool } from "../v3/pool"
import type { Inventory } from "../v3/types"
import { walletScope } from "../wallet-scope"
import { bindCoinGrid } from "./coin-grid"
import { openCoin } from "./coin-sheet.ts"
import { invalidateBalance, openDeposit, readBalance } from "./deposit"
import { shownDrawAmounts } from "./draw-amounts"
import { prepareDrawAudio } from "./draw-audio"
import {
  bindFirstDrawWallet,
  claimLinkedDraw,
  drawDeadline,
  drawInteractiveWaitMs,
  drawTab,
  pressIsCurrent,
  sameDrawAccount,
  sameTabUser,
  takeLinkedDraw,
  type DrawAccount,
  type DrawPress,
  type LinkedDraw,
} from "./draw-intent"
import { takeLinkedDrawAudio } from "./free-draw-intent"
import { pullItem } from "./machine.ts"
import { packSpeaker } from "./pack-opening/audio-context"
import { backGuard } from "./pack-opening/back-guard"
import {
  presentPackReveal,
  type PackDraw,
  type PackResult,
  type PackReveal,
  type PackWait,
} from "./pack-reveal"
import { purchasePanel } from "./purchase-panel"
import { purchaseResultCard } from "./purchase-result"
import { purchaseSource, savedPurchases } from "./purchase-source"
import { clearPurchaseToast } from "./purchase-toast"
import {
  collectRecentEvents,
  isSettlement,
  recentDrawLimit,
  recentDraws,
  requestSlot,
  type RecentEvents,
  type RecentSettlement,
} from "./recent-draws"
import { topSheet, type Sheet } from "./sheet.ts"
import { ticker } from "./ticker"

const slot = <T extends HTMLElement = HTMLElement>(id: string) => {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing #${id}`)
  return node as T
}
// Puts a value into a placeholder of the same size.
const fill = (node: Element | null | undefined, text: string) => {
  if (!node) return
  setText(node, text)
  node.classList.remove("sk")
}

function pendingPack(id: string) {
  return {
    id,
    result: Promise.withResolvers<PackResult | null>(),
    live: false,
    fallback: false,
    closed: false,
    failed: false,
    ready: false,
    seen: undefined as (() => void) | undefined,
    waiting: undefined as PackWait | undefined,
  }
}

type DrawRequest = {
  press: DrawPress
  owner: DrawAccount | null
  noticeOnly?: boolean
  loginStarted?: boolean
  loginExpired?: boolean
  loginCancelled?: boolean
  login?: LoginAccount
  waitingForWallet?: boolean
  connectionMs?: number
  connectionExpired?: boolean
  selecting?: boolean
  /** Keeps the lift and the sound while the wallet chosen for this press replaces the purchase flow. */
  handoff?: boolean
}

/** A press without a known buyer, or too old to draw, only tells the buyer why nothing starts. */
const onlyNotice = (intent: LinkedDraw) => intent.noticeOnly === true || !pressIsCurrent(intent)

export default function market(signal: AbortSignal) {
  const machine = slot("m-action"),
    machinePack = slot("m-stage"),
    evBox = slot("m-ev"),
    leftBox = slot("m-left"),
    recentBox = slot("m-recent"),
    fresh = slot("m-fresh")
  const path = location.pathname
  // A press that has to wait: for the sign-in it opened, or for the page this visit came from.
  const linkedIntent = takeLinkedDraw()
  let awaitingClaim = linkedIntent
  let drawWhenReady: DrawRequest | undefined
  let manuallyPressed = false
  let pageDrawRevision = 0
  let walletWaitTimer: ReturnType<typeof setTimeout> | undefined
  let drawAudio = (linkedIntent && takeLinkedDrawAudio()) || packSpeaker()
  // Guests have no buyer ID. A signed-in buyer without a Privy ID can still have a pending draw.
  let buyerId: string | null | undefined
  let buyerLifetime = new AbortController()
  prepareDrawAudio(signal)
  const back = backGuard(signal, linkedIntent?.route === "client" ? linkedIntent.at : undefined)
  const restDrawAudio = () => drawAudio.rest()
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
    "change",
    (event) => {
      if (event.matches) restDrawAudio()
    },
    { signal },
  )
  document.addEventListener("luster-display", paint, { signal })
  // WebKit can show a keyboard outline when focus moves from a pointer-activated dialog.
  let pointerPressed = linkedIntent?.pointer === true
  const inputEvents = { capture: true, signal }
  const showFocus = () => {
    pointerPressed = false
    for (const control of document.querySelectorAll("[data-pack-pointer-focus]"))
      control.removeAttribute("data-pack-pointer-focus")
  }
  document.addEventListener("pointerdown", () => (pointerPressed = true), inputEvents)
  document.addEventListener(
    "keydown",
    (event) => {
      // Switching to the wallet's window with a shortcut is not a use of the page.
      if (!event.metaKey && !event.altKey && !event.ctrlKey) showFocus()
    },
    inputEvents,
  )
  // A screen reader or a switch can activate a control without a key. The browser can add a pointer press of its own.
  document.addEventListener("click", ({ detail }) => detail || showFocus(), inputEvents)
  function focusControl(control: HTMLElement) {
    control.toggleAttribute("data-pack-pointer-focus", pointerPressed)
    control.focus({ preventScroll: true })
  }

  let snapshot: Inventory | null = null,
    reveal: PackReveal | null = null,
    coinSheet: Sheet | null = null
  // The chain says so before the index has counted the last draw.
  let soldOut = false
  const indexLoad = loads()
  // The last answer fills the page until the new one arrives.
  let known = latestPool() ?? null
  const index = () => (snapshot ?? known)?.index
  const live = () => availableIn(index())
  const showCoin = (serial: number, opener?: HTMLButtonElement) => {
    const { signature } = opener?.closest("li")?.dataset ?? {}
    coinSheet = openCoin(
      serial,
      () => {
        machine.scrollIntoView({ block: "center" })
        machine.querySelector("button")?.focus({ preventScroll: true })
      },
      undefined,
      signal,
      opener,
    )
    // The recent pulls move on under an open sheet, so the pressed card may be gone. The same pull comes round again.
    coinSheet?.dialog.addEventListener("close", () => {
      if (!signature || opener?.isConnected || document.activeElement !== document.body) return
      recentBox
        .querySelector<HTMLElement>(`[data-signature="${CSS.escape(signature)}"] [tabindex="0"]`)
        ?.focus({ preventScroll: true })
    })
  }

  const pulls = ticker<RecentSettlement>(recentBox, (draw) => pullItem(draw, showCoin), signal)
  const paintGrid = bindCoinGrid(false, signal, () => {
    // The loop is larger than the rest of the page. Downloading beside the details, it holds them back.
    const loop = machinePack.querySelector("video")
    if (!loop) return
    loop.autoplay = true
    loop.load()
  })
  const drawBar = slot("draw-bar")
  const observer = new IntersectionObserver((entries) => {
    const entry = entries.at(-1)! // A busy page can deliver several frames at once. The last one is current.
    drawBar.hidden = entry.isIntersecting || entry.boundingClientRect.bottom >= 0
  })
  observer.observe(machine)
  signal.addEventListener(
    "abort",
    () => {
      observer.disconnect()
      coinSheet?.dispose()
      reveal?.dispose()
    },
    { once: true },
  )
  const linked = Number(new URLSearchParams(location.search).get("coin"))
  // A press that goes on to a draw comes first. The coin's sheet would cover it.
  const drawsAtStart = !!linkedIntent && !onlyNotice(linkedIntent)
  if (!drawsAtStart && Number.isInteger(linked) && linked >= 1 && linked <= 100) showCoin(linked)

  if (known) paint()
  const cachedRecent = latestPulls()
  let recentEvents: RecentEvents | undefined =
    cachedRecent && collectRecentEvents(cachedRecent.items)
  type RecentContinuation = {
    page: number
    last: number
    attemptedFor?: ReturnType<typeof walletScope>
  }
  let recentContinuation: RecentContinuation | undefined
  type RecentRead = { pending?: ReturnType<typeof events>; restartable: boolean }
  let recentRead: RecentRead | undefined
  let recentRefreshPending = false
  let interruptedRecentRefresh: NonNullable<ReturnType<typeof walletScope>> | undefined
  const supersededRecentReads = new WeakSet<ReturnType<typeof events>>()
  let recentFailed = false
  const recentUnavailable = "Recent pulls unavailable."
  let shownRecent: RecentSettlement[] = []
  let recentWallet = walletScope()
  let recentUser = session().user?.id
  let recentRestored = false
  let recentRequest: { signature: string; slot: number } | undefined
  let recentDelivery: SavedPurchase | undefined
  let shownTicket: string | undefined
  let showRestorationNotice = false
  const recentSessionTimeout = setTimeout(() => {
    showRestorationNotice = true
    paintRecent()
  }, 12_000)
  const offRecentSession = onSession(paintRecent)
  window.addEventListener("storage", paintRecent, { signal })
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(recentSessionTimeout)
      offRecentSession()
    },
    { once: true },
  )
  const schedule = indexPoll(loadIndex, signal)
  void loadIndex()

  // Coins left, expected value and drop rates go into the placeholders the server rendered.
  function paint() {
    const available = soldOut ? [] : live()
    const odds = available && poolOdds(available)
    fill(evBox, odds?.expectedJpy == null ? "—" : yen(odds.expectedJpy))
    if (odds)
      leftBox.replaceChildren(h("span", {}, String(odds.left)), h("small", {}, "/" + odds.size))
    else setText(leftBox, "—")
    leftBox.parentElement!.style.setProperty(
      "--remaining",
      odds ? percent(odds.left / odds.size) : "0%",
    )
    for (const row of document.querySelectorAll<HTMLElement>("[data-rate]")) {
      const tier = odds?.tiers.find((t) => t.id === row.dataset.rate)
      const rate = tier ? percent(tier.rate) : "—"
      fill(row.querySelector("b"), rate)
      fill(document.querySelector(`[data-legend="${row.dataset.rate}"]`), rate)
      const share = document.querySelector<HTMLElement>(`[data-share="${row.dataset.rate}"]`)
      if (share) share.style.width = rate
      const bar = row.querySelector<HTMLElement>(".rate-bar i")
      if (bar) bar.style.width = tier ? `${Math.max(tier.rate * 100, tier.rate > 0 ? 2 : 0)}%` : "0"
    }
    paintGrid(live())
  }

  async function loadIndex() {
    if (signal.aborted || !fresh.isConnected) return
    const current = indexLoad()
    void loadRecent()
    try {
      const data = await inventory({ limit: 1 })
      if (signal.aborted || !current()) return
      snapshot = data
      schedule(snapshot.index)
      fresh.replaceChildren()
    } catch {
      if (signal.aborted || !current()) return
      snapshot = null
      known = null
      fresh.replaceChildren(
        h("span", {}, "Pool unavailable "),
        h(
          "button",
          { type: "button", className: "link-button", onclick: () => void loadIndex() },
          "Retry",
        ),
      )
    }
    paint()
  }

  // Read independently of the pool. A session decision can continue an already completed read from its next page.
  async function loadRecent(continuation?: RecentContinuation, restarted = false) {
    if (signal.aborted) return
    if (recentRead) {
      if (!continuation) recentRefreshPending = true
      return
    }
    const read: RecentRead = { restartable: !continuation && !restarted }
    const current = () => !signal.aborted && recentRead === read
    recentRead = read
    if (!continuation) recentRefreshPending = false
    let page = continuation?.page ?? 1
    try {
      const answers = new Map(continuation ? recentEvents : undefined)
      let last = continuation?.last ?? 1
      while (page <= last) {
        const query = { page, limit: 50 }
        let pending = events(query)
        // The public API can share a promise with a load started before a wallet switch.
        if (supersededRecentReads.has(pending)) {
          invalidateEvents()
          pending = events(query)
        }
        read.pending = pending
        const batch = await pending
        if (!current()) return
        read.pending = undefined
        last = Math.min(batch.pages, 3)
        page++
        collectRecentEvents(batch.items, answers)
        const unseen = unseenRecent(walletScope(), answers)
        const { visible } = recentDraws(answers, shownRecent, unseen ? [unseen] : [])
        if (visible.length === recentDrawLimit) break
      }
      recentEvents = answers
      recentContinuation = page <= last ? { page, last } : undefined
      recentFailed = false
    } catch (error) {
      if (!current()) return
      recentFailed = true
      const owner = walletScope()
      if (
        !continuation &&
        recentContinuation?.page === page &&
        error instanceof IndexError &&
        error.status === 503 &&
        !sessionRestorationUnresolved() &&
        (!session().authenticated || owner)
      ) {
        // This refresh already asked for the saved continuation in the resolved session.
        recentContinuation.attemptedFor = owner
      }
    } finally {
      if (current()) {
        recentRead = undefined
        readPendingRecentRefresh()
        paintRecent()
      }
    }
  }

  function readPendingRecentRefresh(restart = false) {
    if ((!recentRefreshPending && !restart) || recentRead) return
    // A new index update or an interrupted refresh calls for a fresh first page.
    invalidateEvents()
    void loadRecent(undefined, restart)
  }

  function unseenRecent(owner: ReturnType<typeof walletScope>, items: RecentEvents) {
    if (!owner) return
    let saved: ReturnType<typeof savedPurchases>
    try {
      saved = savedPurchases(owner.address)
    } catch {
      return
    }
    const open = saved?.open
    if (!open || (owner === recentWallet && open.ticket === shownTicket)) return
    const result = (
      saved?.results.find(({ ticket }) => ticket === open.ticket) ??
      (owner === recentWallet && recentDelivery?.ticket === open.ticket
        ? recentDelivery
        : undefined)
    )?.signature
    const request = open.signature
    if (result) return { request, result }
    const remembered = owner === recentWallet && recentRequest?.signature === request
    const slot = remembered ? recentRequest?.slot : requestSlot(items, request)
    if (!remembered && slot !== undefined && owner === recentWallet)
      recentRequest = { signature: request, slot }
    return { request, slot }
  }

  function paintRecent() {
    if (signal.aborted) return
    const owner = walletScope()
    const { ready, authenticated, user } = session()
    const restoring = sessionRestorationUnresolved()
    // The first wallet decision can reuse the public history and its position.
    if (recentRestored && (owner !== recentWallet || user?.id !== recentUser)) {
      const pending = recentRead?.pending
      if (pending) supersededRecentReads.add(pending)
      if (
        recentRead?.restartable &&
        recentEvents &&
        recentWallet &&
        authenticated &&
        !owner &&
        user?.id === recentUser
      ) {
        interruptedRecentRefresh = recentWallet
      }
      recentRead = undefined
      recentRequest = undefined
      recentDelivery = undefined
      shownTicket = undefined
      shownRecent = []
      pulls.clear()
      if (pending && !recentEvents) {
        // There is no completed history to show, so replace the shared in-flight read.
        invalidateEvents()
        void loadRecent()
      }
    }
    recentWallet = owner
    recentUser = user?.id
    if (!restoring && (!authenticated || owner)) {
      recentRestored = true
      const interrupted = interruptedRecentRefresh
      interruptedRecentRefresh = undefined
      readPendingRecentRefresh(
        !!owner && interrupted?.address === owner.address && interrupted.user === owner.user,
      )
    }
    if (
      (restoring || (authenticated && !owner)) &&
      hasUnopenedPurchases(clusters.devnet.programId)
    ) {
      shownRecent = []
      pulls.clear(!recentRestored && !showRestorationNotice && !ready)
      if (showRestorationNotice || ready) pulls.note(recentUnavailable)
      return
    }
    if (!recentEvents) {
      if (recentFailed) pulls.note(recentUnavailable)
      return
    }
    const unseen = unseenRecent(owner, recentEvents)
    const recent = recentDraws(recentEvents, shownRecent, unseen ? [unseen] : [])
    shownRecent = recent.visible
    const withheld =
      unseen && (!unseen.result || Array.from(recentEvents.values()).some(isSettlement))
    pulls.show(recent, withheld ? recentUnavailable : undefined)
    const continuation = recentContinuation
    if (
      !recentRead &&
      !restoring &&
      (!authenticated || owner) &&
      recent.visible.length < recentDrawLimit &&
      continuation &&
      continuation.attemptedFor !== owner
    ) {
      // Keep the position until a read succeeds. Session notifications alone do not retry a failure.
      continuation.attemptedFor = owner
      void loadRecent(continuation)
    }
  }

  // --- The purchase belongs to the current buyer and wallet.
  type Flow = ReturnType<typeof purchaseFlow<SavedPurchase>>
  const price = drawPrice()
  let flow: Flow | undefined
  let sourceFailed = false
  let state: PurchaseState | undefined
  let current: ReturnType<typeof walletScope> | undefined
  let running: AbortController | undefined
  let cancelledPreparation = false
  /** The press the purchase flow is answering. */
  let drawing: DrawRequest | undefined
  let connectionNotice: (() => void) | undefined
  signal.addEventListener("abort", dropDraw, { once: true })
  /** A purchase that has not asked for its signature ends when the buyer leaves the draw. */
  function leave() {
    pageDrawRevision++
    dropDraw()
  }
  window.addEventListener("pagehide", leave, { signal })
  document.addEventListener("luster-leave", leave, { signal })
  document.addEventListener(
    "luster-deposit-press",
    () => {
      leave()
      if (state?.own?.stage !== "preparing") return
      cancelledPreparation = true
      show(state, { tell: false })
    },
    { signal },
  )
  document.addEventListener(
    "luster-draw-cancel",
    () => {
      if (
        awaitingClaim ||
        (drawWhenReady && drawWhenReady !== drawing && "id" in drawWhenReady.press)
      )
        dropDraw()
    },
    { signal },
  )
  window.addEventListener(
    "popstate",
    () => {
      if (location.pathname !== path) leave()
    },
    { signal },
  )
  signal.addEventListener("abort", () => connectionNotice?.(), { once: true })
  /** The signature of the purchase on the page, which identifies it to the analytics. */
  let purchased: string | undefined
  let resumePurchase = (_check = false, _activate = false) => false
  /** The last press, and its button: an event forgets its button once it has been handled. */
  let pressed: { event?: MouseEvent; button?: EventTarget | null } = {}

  const show = purchasePanel({
    action: machine,
    bar: drawBar,
    waitingForCancelledDraw: () => cancelledPreparation,
    onDraw: draw,
    onCheck() {
      if (resumePurchase(true, true)) return
      if (flow) return void flow.check()
      if (state) onState({ ...state, checking: true })
      startFlow(true)
    },
    onStock(next) {
      soldOut = next
      paint()
    },
    signal,
  })

  /** One press: signs in, and comes back here, or starts the purchase. */
  function draw(event?: MouseEvent, shown?: DrawPress["shown"]) {
    const { ready, authenticated, user, wallet } = session()
    if (!ready) return
    const account =
      walletScope() ??
      ((wallet.kind === "unselected" || wallet.kind === "creating") && user?.id
        ? { user: user.id, address: null }
        : null)
    if (event) {
      const activation = drawTab().drawActivation?.(event, account)
      if (activation === "cancel") {
        event.preventDefault()
        return
      }
      if (activation === "draw") shown = shownDrawAmounts(event.currentTarget)
      pressed = { event, button: event.currentTarget }
    }
    manuallyPressed = true
    if (answeredByPurchase(shown, event?.isTrusted)) return
    if (authenticated && !account) return
    clearTimeout(walletWaitTimer)
    reloadFailedSource()
    if (event?.isTrusted) drawAudio.activate()
    drawWhenReady = { press: { at: Date.now(), account, shown }, owner: account }
    continueDraw()
  }
  /** Whether the purchase on the page answers a press by itself, so that the press starts no other. */
  function answeredByPurchase(shown: ShownDrawAmounts | undefined, activate?: boolean) {
    // The press that is choosing a wallet goes on by itself.
    if (drawWhenReady?.handoff) return true
    if (!flow || current !== walletScope()) return false
    flow.noteDrawAmounts(shown)
    if (resumePurchase(false, activate) || state?.own || state?.checking) return true
    // Only a reload can start another purchase. The same notice answers the press.
    if (state?.quoteIssue !== "reload") return false
    show(state, { asked: true })
    return true
  }
  function reloadFailedSource() {
    if (flow || !sourceFailed) return
    clearPurchaseToast()
    startFlow(true)
  }
  /** Not enough SOL for one draw. Pressing the draw again while the sheet leaves starts over. */
  function addSol(shortfall?: DrawShortfall) {
    const { event, button } = pressed
    const trigger =
      button instanceof HTMLElement && button.isConnected && button.getClientRects().length
        ? button
        : (drawBar.getClientRects().length ? drawBar : machine).querySelector("button")!
    openDeposit(event, { trigger, open: draw, onPress: () => drawAudio.activate() }, { shortfall })
  }
  function continueDraw() {
    const pending = drawWhenReady
    if (!pending || signal.aborted) return
    if (location.pathname !== path) return dropDraw()
    if (pending.selecting) return
    const discard = () => {
      if (drawWhenReady === pending) dropDraw()
    }
    const { ready, authenticated, user, wallet } = session()
    if (!pending.noticeOnly && !pending.press.account && !pressIsCurrent(pending.press)) {
      if (!pending.loginStarted) return discard()
      pending.loginExpired = true
      clearTimeout(walletWaitTimer)
    }
    if (!ready) return
    const scope = walletScope()
    if (pending.noticeOnly) {
      const owner = pending.owner
      if (
        authenticated &&
        pending.press.tabAccount &&
        !sameTabUser(pending.press, user?.id ?? null)
      )
        return discard()
      if (owner && (!authenticated || owner.user !== (user?.id ?? null))) return discard()
      if (owner?.address && scope && !sameDrawAccount(owner, scope)) return discard()
      if (!flow || current !== scope || (authenticated && wallet.kind === "creating")) return
      discard()
      flow.noteExpiredPress()
      return
    }
    if (pending.loginExpired) {
      if (pending.loginCancelled) {
        if (authenticated) return discard()
      } else {
        if (!pending.login || !authenticated) return
        if (pending.login.user !== (user?.id ?? null)) return discard()
        if (!scope) return
      }
      if (!flow || current !== scope) return
      discard()
      flow.noteExpiredPress()
      return
    }
    if (!pending.owner && !pending.login) {
      if (pending.loginStarted) return
      if (authenticated) return discard()
      pending.loginStarted = true
      const loginAbandoned = () => {
        if (drawWhenReady !== pending || signal.aborted) return
        if (!pending.loginExpired && pressIsCurrent(pending.press)) return discard()
        pending.loginCancelled = true
        continueDraw()
      }
      walletWaitTimer = setTimeout(continueDraw, drawDeadline(pending.press) - Date.now())
      void signIn(
        (account) => {
          if (drawWhenReady !== pending || signal.aborted) return
          if (!account) return loginAbandoned()
          pending.login = account
          continueDraw()
        },
        (retryable) => {
          if (!retryable) loginAbandoned()
        },
      ).catch(loginAbandoned)
      return
    }
    if (!pending.owner) {
      if (!authenticated) return
      if (
        !pending.login ||
        pending.login.user !== (user?.id ?? null) ||
        pending.login.address === undefined
      )
        return discard()
      if (!scope && wallet.kind !== "unselected") return
      pending.owner = { user: pending.login.user, address: pending.login.address }
    }
    let owner = pending.owner
    if (!authenticated || owner.user !== (user?.id ?? null) || !ownSession(pending.press))
      return discard()
    if (scope && owner.address === null) pending.owner = owner = scope
    if (scope && !sameDrawAccount(owner, scope)) return discard()
    if (wallet.kind === "connecting") pending.waitingForWallet = true
    if (pending.waitingForWallet) {
      clearTimeout(walletWaitTimer)
      if (!pressIsCurrent(pending.press)) {
        if (flow) {
          discard()
          flow.noteExpiredPress()
        }
        return
      }
      if (wallet.kind === "connecting") {
        walletWaitTimer = setTimeout(continueDraw, drawDeadline(pending.press) - Date.now())
        return
      }
      if (wallet.kind !== "connected") return discard()
    }
    if (!scope && wallet.kind !== "unselected") return
    if (!flow || current !== scope) return
    if (resumePurchase() || state?.own || state?.checking) return discard()
    connectionNotice?.()
    clearTimeout(walletWaitTimer)
    pending.selecting = !scope
    if (scope) drawWhenReady = undefined
    const revision = pageDrawRevision
    drawing = pending
    void flow
      .draw((quoted) => {
        // Back changes the address before `popstate` tells this page that the buyer leaves it.
        if (signal.aborted || pageDrawRevision !== revision || location.pathname !== path)
          return "differentAccount"
        if (!ownSession(pending.press)) return "differentAccount"
        if (scope) {
          if (!sameDrawAccount(owner, walletScope())) return "differentAccount"
        } else if (drawWhenReady !== pending || session().user?.id !== owner.user) {
          return "differentAccount"
        }
        return !pending.connectionExpired &&
          (quoted || pressIsCurrent(pending.press, Date.now(), pending.connectionMs))
          ? null
          : "expired"
      }, pending.press.shown)
      .finally(() => {
        if (pending.selecting) discard()
      })
  }

  /** A visitor's press gets its account from the sign-in it opens. */
  function ownSession(press: DrawPress) {
    const { authenticated, user } = session()
    return !press.account || sameTabUser(press, authenticated ? (user?.id ?? null) : undefined)
  }

  function forgetDraw() {
    clearTimeout(walletWaitTimer)
    awaitingClaim = undefined
    drawWhenReady = undefined
  }
  /** Ends a press that starts no purchase. */
  function dropDraw() {
    if (drawWhenReady?.handoff) {
      // The old wallet was waiting to connect. Its next state must not stop the same speaker again.
      if (state?.own?.stage === "wallet") state = { ...state, own: null }
      delete machinePack.dataset.purchaseLift
    }
    forgetDraw()
    restDrawAudio()
  }

  function onState(next: PurchaseState, panel?: Parameters<typeof show>[1]) {
    const timedOut =
      next.after?.kind === "signatureTimeout" && state?.after?.kind !== next.after.kind
    if (state?.own && (!next.own || next.own.unread) && !drawWhenReady?.handoff) {
      const speaker = drawAudio
      // Delivery takes the speaker synchronously just after the purchase is cleared.
      queueMicrotask(() => {
        if (drawAudio === speaker) speaker.rest()
      })
    }
    if (next.own?.stage === "preparing" && state?.own?.stage !== "preparing") {
      machinePack.dataset.purchaseLift = ""
      void import("./pack-opening/opening").catch(reportError)
    } else if (!next.own && !drawWhenReady?.handoff) delete machinePack.dataset.purchaseLift
    if (next.own?.stage !== "preparing") cancelledPreparation = false
    state = next
    show(next, panel)
    if (timedOut) focusPurchase()
    const signature = next.own?.signature
    if (!signature || signature === purchased) return
    purchased = signature
    emit("operation_start", { operation: "draw", transaction_mode: "on_chain" })
    receipt("remember", "draw", signature)
  }

  function focusPurchase() {
    if (!machine.isConnected || location.pathname !== path) return
    const trigger = pressed.button instanceof HTMLElement ? pressed.button : null
    const visible = trigger?.getClientRects().length ? trigger : machine.querySelector("button")
    if (visible) focusControl(visible)
  }

  function startFlow(restart = false) {
    const scope = walletScope()
    if (signal.aborted || (!restart && scope === current)) return
    if (restart || current) restDrawAudio()
    current = scope
    sourceFailed = false
    running?.abort()
    connectionNotice?.()
    running = new AbortController()
    const flowSignal = AbortSignal.any([signal, running.signal])
    void runFlow(scope, flowSignal).catch((error: unknown) => {
      if (flowSignal.aborted || !machine.isConnected) return
      const asked = !!(drawWhenReady || awaitingClaim)
      dropDraw()
      if (location.pathname !== path) return
      sourceFailed = true
      console.error(error)
      onState({ ...initialPurchase, pool: "unreadable" }, { asked })
    })
  }
  async function runFlow(scope: ReturnType<typeof walletScope>, flowSignal: AbortSignal) {
    // Selecting a wallet starts its own flow, but the buyer's connection can finish across that change.
    const connectionSignal = scope ? flowSignal : AbortSignal.any([signal, buyerLifetime.signal])
    // A finished reveal belongs to the wallet that drew it.
    reveal?.dispose()
    reveal = null
    flow = undefined
    resumePurchase = () => false
    if (!drawWhenReady?.handoff) delete machinePack.dataset.purchaseLift
    const active = () => !flowSignal.aborted && walletScope() === scope
    const onPage = () => active() && machine.isConnected && location.pathname === path
    const wallet = scope?.address ?? null
    const source = await purchaseSource({
      wallet,
      price: price ?? 0,
      active,
      indexedPool: () => indexedPool(index()),
      signal: flowSignal,
    })
    if (!active()) return
    if (source.start.own) {
      forgetDraw()
      delete machinePack.dataset.purchaseLift
    }
    purchased = source.start.own?.signature
    const restored = source.start.own?.ticket
    let pending = restored ? pendingPack(restored) : undefined
    let openedElsewhere: string | undefined
    let onVisible: (() => void) | undefined
    let clearReady: (() => void) | undefined
    let showTimer: ReturnType<typeof setTimeout> | undefined
    function stopShowTimer() {
      clearTimeout(showTimer)
      showTimer = undefined
    }
    function paintPending() {
      if (state) show(state, { tell: false, unseen: !!pending?.ready })
    }
    flowSignal.addEventListener(
      "abort",
      () => {
        stopShowTimer()
        clearReady?.()
      },
      { once: true },
    )
    flow = purchaseFlow({
      services: {
        ...source.services,
        // Without a valid price there is nothing to offer, whatever the chain says.
        ...(price === null && { readIntake: () => Promise.reject(new Error("No price is set")) }),
        async canPay(cost) {
          // When no account has been selected, the new wallet's flow checks its balance after connection.
          if (!wallet && session().wallet.kind === "unselected") return true
          return source.services.canPay(cost)
        },
        buy: (progress) =>
          source.services.buy({
            ...progress,
            // A page pressed in the menu ends this one, unless the buyer takes the press back.
            async canStart(wait) {
              const { signal, when } = wait
              const stays = () => !signal.aborted && !flowSignal.aborted && progress.canStart(wait)
              if (when === "quoteReceived") return stays()
              if (when === "openingWallet") return !pressedMenu() && stays()
              if (!stays()) return false
              await noPress(signal)
              return stays()
            },
          }),
        connectWallet(walletOpens) {
          if (wallet && session().wallet.signer?.address === wallet) return
          const request = drawing
          if (!request) return
          return connectForDraw(request, walletOpens)
        },
      },
      price: price ?? 0,
      start: { ...source.start, rentReturns: !!document.documentElement.dataset.rentReturns },
      signal: flowSignal,
      hidden: () => document.hidden,
      onChange(next) {
        if (!active()) return
        queueMicrotask(paintRecent)
        // Two refusals in a row can also mean that the site builds its quotes wrong.
        if (next.held && !state?.held && next.after?.kind === "refused")
          reportError(new Error("Two purchases in a row were refused"))
        const live = pending?.live ?? false
        const refunding = next.own?.stage === "refunding"
        if (
          pending &&
          !pending.seen &&
          (refunding || next.after?.kind === "refused" || next.after?.kind === "refunded")
        ) {
          pending.failed = true
          pending.result.resolve(null)
          if (!live && !pending.fallback && !(pending.closed && refunding)) {
            pending = undefined
            onVisible = undefined
            stopShowTimer()
            // The purchase stays while its refund is on the way, and no pack will open to lower this one.
            delete machinePack.dataset.purchaseLift
          }
        }
        if (live) reveal?.unread(!!next.own?.unread && !next.checking)
        onState(next, {
          tell: !live && !(pending && next.own?.unread && !pending.closed && !pending.fallback),
          unseen: !!pending?.ready,
        })
        const ticket = next.own?.ticket
        // Another tab has shown the result of `openedElsewhere`, so no result comes for its pack here.
        if (ticket && ticket !== openedElsewhere && !pending && next.own?.stage !== "refunding") {
          // The fresh send sets its own 600ms limit below in this turn. An existing purchase can open at once.
          queueMicrotask(() => {
            if (!onPage() || pending || state?.own?.ticket !== ticket) return
            pending = pendingPack(ticket)
            displayPending(pending)
          })
        }
      },
      onSubmitted(submission) {
        if (!active()) return
        const entry = (pending = pendingPack(submission.ticket))
        let opened = false
        const open = () => {
          if (opened || pending !== entry) return
          opened = true
          stopShowTimer()
          displayPending(entry, machinePack)
        }
        showTimer = setTimeout(open, Math.max(0, submission.signedAt + 600 - performance.now()))
        void submission.accepted.then((accepted) => {
          if (accepted) open()
        })
      },
      onDelivered: deliver,
      onShort: addSol,
      onConnectionFailure(result) {
        restDrawAudio()
        connectionNotice = showWalletConnectionFailure(result, {
          address: wallet ?? undefined,
          purchase: true,
          retry: () => {
            if (active()) draw()
          },
        })
      },
    })
    const { resume } = flow
    resumePurchase = (check, activate) => {
      if (state?.own?.stage === "refunding" && !pending?.live) {
        if (check) void flow?.check()
        else {
          clearPurchaseToast()
          show(state)
        }
        return true
      }
      if (!pending) return false
      if (pending.fallback) {
        if (state?.own?.unread) {
          if (check) void flow?.check()
          else {
            clearPurchaseToast()
            show(state)
          }
        }
        return true
      }
      if (pending.closed && !pending.failed) {
        if (!canReopen(pending)) return false
        if (activate) drawAudio.activate()
        if (check) void flow?.check()
        displayPending(pending, undefined, true)
      }
      return true
    }
    if (pending) displayPending(pending)
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) return
        resume()
        onVisible?.()
      },
      {
        signal: flowSignal,
      },
    )
    void source.replaced?.then(() => {
      if (!active()) return
      current = undefined
      startFlow()
    })
    if (source.unchecked) void source.checkBlock(source.unchecked)
    if (wallet) await readBalance(wallet).catch(() => {})
    if (active() && machine.isConnected) continueDraw()

    function displayPending(
      entry: NonNullable<typeof pending>,
      origin?: HTMLElement,
      fromLight = false,
    ) {
      if (!active() || pending !== entry || entry.live || entry.fallback || entry.failed) return
      if (!onPage()) {
        const wasClosed = entry.closed
        entry.closed = true
        if (!wasClosed && entry.ready) notifyDelivery(entry)
        return
      }
      if (fromLight && !canReopen(entry)) return
      if (document.hidden) {
        onVisible = () => displayPending(entry, origin, fromLight)
        return
      }
      onVisible = undefined
      clearReady?.()
      clearPurchaseToast()
      entry.live = true
      entry.closed = false
      beginOpening(
        scope,
        {
          id: entry.id,
          result: entry.result.promise,
          origin: machinePack,
          flyFromOrigin: !!origin,
          fromLight,
          waiting: entry.ready ? undefined : entry.waiting,
        },
        () => {
          if (!active() || pending !== entry) return
          entry.live = false
          entry.fallback = true
          delete machinePack.dataset.purchaseLift
          if (state) show(state, { unseen: entry.ready })
        },
        () => {
          shownTicket = entry.id
          entry.seen?.()
          paintRecent()
          if (pending === entry) {
            pending = undefined
            paintPending()
          }
        },
        (waiting) => {
          const fellBack = entry.fallback
          entry.live = false
          entry.fallback = false
          if (!active() || pending !== entry) return
          stopShowTimer()
          onVisible = undefined
          delete machinePack.dataset.purchaseLift
          entry.waiting = waiting
          entry.closed = true
          if (entry.failed) {
            // Keep a timed-out opening available for delivery while the refund is still pending.
            if (!fellBack || state?.own?.stage !== "refunding") pending = undefined
            if (state) show(state)
            focusPurchase()
          } else if (entry.ready) {
            notifyDelivery(entry)
          } else if (state?.own?.unread) {
            show(state)
            focusPurchase()
          }
        },
      )
      reveal?.unread(!!state?.own?.unread && !state?.checking)
    }

    function canReopen(entry: NonNullable<typeof pending>) {
      if (source.hasOpen?.(entry.id) !== false) return true
      openedElsewhere = entry.id
      pending = undefined
      onVisible = undefined
      clearReady?.()
      paintPending()
      return false
    }

    function notifyDelivery(entry: NonNullable<typeof pending>) {
      if (!active() || pending !== entry) return
      if (document.hidden) {
        onVisible = () => notifyDelivery(entry)
        return
      }
      onVisible = undefined
      if (!canReopen(entry)) return
      clearReady?.()
      clearReady = showToast({
        kind: "success",
        title: "Your coin is here",
        action: {
          label: "See it",
          run() {
            drawAudio.activate()
            displayPending(entry, undefined, true)
          },
        },
        stays: true,
      })
    }

    async function connectForDraw(request: DrawRequest, walletOpens: () => void) {
      const before = Date.now()
      const beforeMs = request.connectionMs ?? 0
      const limit = request.press.account
        ? drawInteractiveWaitMs - beforeMs
        : drawDeadline(request.press) - before
      if (!pressIsCurrent(request.press, before, beforeMs) || limit <= 0) {
        request.connectionExpired = true
        return "cancelled"
      }
      walletOpens()
      if (!wallet) request.handoff = true
      const timeout = new AbortController()
      const timer = setTimeout(() => timeout.abort(), limit)
      const result = await reconnectWallet(
        AbortSignal.any([connectionSignal, timeout.signal]),
      ).finally(() => clearTimeout(timer))
      const waited = Math.max(0, Date.now() - before)
      request.connectionMs = beforeMs + waited
      request.connectionExpired = timeout.signal.aborted || waited >= limit
      if (request.connectionExpired) return "cancelled"

      if (
        result !== "connected" ||
        wallet ||
        connectionSignal.aborted ||
        !request.selecting ||
        request !== drawWhenReady
      )
        return result
      const selected = walletScope()
      const owner = request.owner
      if (
        !owner ||
        !selected ||
        owner.user !== selected.user ||
        (owner.address !== null && owner.address !== selected.address)
      ) {
        dropDraw()
        return "mismatch"
      }
      request.owner = selected
      request.selecting = false
      continueDraw()
      return result
    }

    function deliver(result: SavedPurchase, seen: () => void) {
      if (!active()) return
      recentDelivery = result
      paintRecent()
      forgetDraw()
      if (result.ticket === openedElsewhere) return
      if (pending?.id !== result.ticket) pending = pendingPack(result.ticket)
      else if (pending.failed) {
        // The old opening already received null. Its exit must leave the replacement alone.
        const previous = pending.live || pending.fallback ? reveal : null
        pending = pendingPack(result.ticket)
        pending.closed = true
        if (previous) {
          reveal = null
          previous.dispose()
        }
      }
      const entry = pending
      if (entry.ready) return
      if (purchased) receipt("confirm", "draw", purchased)
      let check: BlockCheck = result.check ?? { kind: "checking" }
      let card: ReturnType<typeof purchaseResultCard> | undefined
      const again = (event: MouseEvent) => {
        if (!active()) return
        const activation = drawTab().drawActivation?.(event, walletScope())
        if (activation === "cancel") {
          event.preventDefault()
          return
        }
        const shown = activation === "draw" ? shownDrawAmounts(event.currentTarget) : undefined
        reveal?.close()
        if (event.isTrusted) drawAudio.activate()
        draw(undefined, shown)
      }
      entry.seen = seen
      entry.ready = true
      paintPending()
      entry.result.resolve({
        tier: prizeOf(result.serial).tier,
        renderCard: () => (card = purchaseResultCard(result, check, again, flowSignal)),
      })
      if (entry.closed) notifyDelivery(entry)
      else if (!entry.live && showTimer === undefined) displayPending(entry)
      void source.checkBlock(result).then((answer) => {
        if (!answer) return
        check = answer
        card?.showCheck(answer)
        if (answer.kind === "mismatched") {
          const error = new Error("Both providers contradict the block value of a draw")
          error.name = "BlockValueMismatch"
          reportError(error)
        }
      })
      if (wallet) {
        invalidateBalance(wallet)
        void readBalance(wallet).catch(() => {})
      }
      void source.indexDelivery(loadIndex).catch(() => {})
    }
  }

  function beginOpening(
    owner: ReturnType<typeof walletScope>,
    draw: PackDraw,
    onFallback: () => void,
    seen: () => void,
    onExit: (waiting?: PackWait) => void,
  ) {
    const isCurrent = () =>
      !signal.aborted &&
      machine.isConnected &&
      reveal === opening &&
      walletScope() === owner &&
      location.pathname === path
    // A coin can arrive while the buyer reads another sheet. The opening covers it and gives it back.
    const before = document.activeElement
    const focusDraw = () => {
      if (!isCurrent()) return
      const sheet = topSheet()
      if (sheet) {
        const back = sheet.contains(before) ? before : sheet.querySelector(".sheet-close")
        if (back instanceof HTMLElement) back.focus({ preventScroll: true })
        return
      }
      focusPurchase()
    }
    reveal?.close()
    const speaker = drawAudio
    drawAudio = packSpeaker()
    const opening = presentPackReveal(draw, {
      speaker,
      back,
      isCurrent,
      focusControl,
      onFallback,
      onResultShown: seen,
      onExit: (waiting) => {
        onExit(waiting)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) focusDraw()
        })
      },
      onResultClose: focusDraw,
    })
    reveal = opening
  }

  const off = onSession(({ ready, authenticated, user }) => {
    if (ready && !authenticated && awaitingClaim?.account) awaitingClaim = undefined
    const nextBuyerId = authenticated ? (user?.id ?? null) : undefined
    const buyerChanged = buyerId !== undefined && buyerId !== nextBuyerId
    if (buyerChanged) {
      buyerLifetime.abort()
      buyerLifetime = new AbortController()
    }
    buyerId = nextBuyerId
    const lostWallet = current != null && walletScope() !== current
    if (buyerChanged || lostWallet) {
      // Privy shows the embedded wallet first and names the wallet of this sign-in right after. The press that asked
      // for the sign-in still waits for that answer.
      const signingIn = !buyerChanged && drawWhenReady?.loginStarted && !drawWhenReady.login
      if (!signingIn) {
        forgetDraw()
        restDrawAudio()
        pressed = {}
      }
      drawing = undefined
      running?.abort()
      running = undefined
      flow = undefined
      sourceFailed = false
      resumePurchase = () => false
      current = undefined
      purchased = undefined
      connectionNotice?.()
      connectionNotice = undefined
      reveal?.dispose()
      reveal = null
      state = undefined
      onState(initialPurchase)
    }
    if (!ready) return
    if (authenticated) bindFirstDrawWallet(awaitingClaim, walletScope())
    startFlow()
    continueDraw()
  })
  signal.addEventListener("abort", off, { once: true })
  function continueLinkedDraw(intent: LinkedDraw) {
    const noticeOnly = onlyNotice(intent)
    const claim = noticeOnly ? Promise.resolve(false) : claimLinkedDraw(intent)
    void claim.then((claimed) => {
      if (signal.aborted || manuallyPressed) return
      // A later press waits for its own claim.
      if (awaitingClaim && awaitingClaim !== intent) return
      const pending = awaitingClaim
      awaitingClaim = undefined
      if (!pending) return restDrawAudio()
      const expired = Date.now() >= drawDeadline(pending)
      if (!claimed && !noticeOnly && !expired) return restDrawAudio()
      drawWhenReady = { press: pending, owner: pending.account, noticeOnly: noticeOnly || expired }
      continueDraw()
    })
  }
  if (linkedIntent) continueLinkedDraw(linkedIntent)
  // A press on the opening screen of another page, over this one.
  document.addEventListener(
    "luster-linked-draw",
    () => {
      const intent = takeLinkedDraw()
      if (!intent) return
      reloadFailedSource()
      // The press made its speaker the one that plays, so a purchase already under way needs it too.
      drawAudio = takeLinkedDrawAudio() ?? drawAudio
      const shown =
        !onlyNotice(intent) && intent.account && sameDrawAccount(intent.account, walletScope())
          ? intent.shown
          : undefined
      if (answeredByPurchase(shown)) {
        if (!state?.own && !drawWhenReady?.handoff) restDrawAudio()
        return
      }
      manuallyPressed = false
      pressed = {}
      pointerPressed = intent.pointer === true
      forgetDraw()
      awaitingClaim = intent
      continueLinkedDraw(intent)
    },
    { signal },
  )
}
