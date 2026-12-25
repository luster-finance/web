// Market: the draw panel, the prize pool and recent pulls. The page itself is server-rendered
// (src/market-page.tsx); this module fills its placeholders and runs the purchase of one draw.
//   src/gacha/purchase.ts        when to read, when the wallet may open, and what each answer means
//   src/gacha/purchase-chain.ts  the quote, the one signature and the finalized result, through the contracts SDK
//   src/edition/purchase-panel.ts  the button, its text and the network cost
import { emit, receipt } from "../analytics/browser"
import type { BlockCheck } from "../gacha/block-check"
import { drawPrice } from "../gacha/draw-price"
import { percent, poolOdds, prizeOf } from "../gacha/prizes.ts"
import { purchaseFlow } from "../gacha/purchase"
import type { SavedPurchase } from "../gacha/purchase-record"
import { initialPurchase, type PurchaseState } from "../gacha/purchase-view"
import { displayYen as yen, setText } from "../i18n/browser"
import { showWalletConnectionFailure } from "../operation-notice"
import { onSession, reconnectWallet, session, signIn, type LoginAccount } from "../privy.ts"
import { h, loads } from "../ui.ts"
import { events, inventory, indexPoll, latestPool, latestPulls } from "../v3/api.ts"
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
  pressIsCurrent,
  sameDrawAccount,
  takeLinkedDraw,
  type DrawAccount,
  type DrawPress,
} from "./draw-intent"
import { takeLinkedDrawAudio } from "./free-draw-intent"
import { pullItem, type RecentDraw } from "./machine.ts"
import { packSpeaker } from "./pack-opening/audio-context"
import { presentPackReveal, type PackResult, type PackReveal } from "./pack-reveal"
import { purchasePanel } from "./purchase-panel"
import { purchaseResultCard } from "./purchase-result"
import { purchaseSource } from "./purchase-source"
import { settlements } from "./recent-draws"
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

type DrawRequest = {
  press: DrawPress
  owner: DrawAccount | null
  noticeOnly?: boolean
  loginStarted?: boolean
  loginExpired?: boolean
  loginCancelled?: boolean
  login?: LoginAccount
  event?: MouseEvent
  button?: EventTarget | null
  waitingForWallet?: boolean
  connectionMs?: number
  connectionExpired?: boolean
  selecting?: boolean
}

export default function market(signal: AbortSignal) {
  const machine = slot("m-action"),
    evBox = slot("m-ev"),
    leftBox = slot("m-left"),
    recentBox = slot("m-recent"),
    fresh = slot("m-fresh")
  // A press that has to wait: for the sign-in it opened, or for the page this visit came from.
  const linkedIntent = takeLinkedDraw()
  let awaitingClaim = linkedIntent
  let drawWhenReady: DrawRequest | undefined
  let manuallyPressed = false
  let pageDrawRevision = 0
  let walletWaitTimer: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener("abort", () => clearTimeout(walletWaitTimer), { once: true })
  let drawAudio = (linkedIntent && takeLinkedDrawAudio()) || packSpeaker()
  // Guests have no buyer ID. A signed-in buyer without a Privy ID can still have a pending draw.
  let buyerId: string | null | undefined
  let buyerLifetime = new AbortController()
  prepareDrawAudio(signal)
  const restDrawAudio = () => drawAudio.rest()
  signal.addEventListener("abort", restDrawAudio, { once: true })
  window.addEventListener(
    "pagehide",
    () => {
      clearTimeout(walletWaitTimer)
      pageDrawRevision++
      awaitingClaim = undefined
      drawWhenReady = undefined
      restDrawAudio()
    },
    { signal },
  )
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
    "change",
    (event) => {
      if (event.matches) restDrawAudio()
    },
    { signal },
  )
  document.addEventListener("luster-display", paint, { signal })

  let snapshot: Inventory | null = null,
    reveal: PackReveal | null = null,
    coinSheet: Sheet | null = null
  // The chain says so before the index has counted the last draw.
  let soldOut = false
  const indexLoad = loads()
  const recentLoad = loads()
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

  const pulls = ticker(recentBox, (draw) => pullItem(draw, showCoin), signal)
  const paintGrid = bindCoinGrid(false, signal)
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
  if (Number.isInteger(linked) && linked >= 1 && linked <= 100) showCoin(linked)

  if (known) paint()
  const recent = latestPulls()
  if (recent) pulls.show(settlements(recent).slice(0, 8))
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

  // Recent pulls load on their own: a slow history read never holds back the pool, sign-in or a draw. Events of
  // every kind share the pages, so this reads on until it has eight settlements or three pages.
  async function loadRecent() {
    const current = recentLoad()
    try {
      const draws: RecentDraw[] = []
      for (let page = 1, pages = 1; page <= Math.min(pages, 3) && draws.length < 8; page++) {
        const batch = await events({ page, limit: 50 })
        if (signal.aborted || !current()) return
        pages = batch.pages
        draws.push(...settlements(batch))
      }
      if (current()) pulls.show(draws.slice(0, 8))
    } catch {
      if (!signal.aborted && current()) pulls.note("Recent pulls unavailable.")
    }
  }

  // --- The purchase belongs to the current buyer and wallet.
  type Flow = ReturnType<typeof purchaseFlow<SavedPurchase>>
  const price = drawPrice()
  let flow: Flow | undefined
  let state: PurchaseState | undefined
  let current: ReturnType<typeof walletScope> | undefined
  let running: AbortController | undefined
  let connectionNotice: (() => void) | undefined
  signal.addEventListener("abort", () => connectionNotice?.(), { once: true })
  /** The signature of the purchase on the page, which identifies it to the analytics. */
  let purchased: string | undefined
  /** The last press, and its button: an event forgets its button once it has been handled. */
  let pressed: DrawRequest | undefined

  const show = purchasePanel({
    action: machine,
    bar: drawBar,
    onDraw: draw,
    onCheck() {
      if (flow) return void flow.check()
      if (state) onState({ ...state, checking: true })
      current = undefined
      startFlow()
    },
    onStock(next) {
      soldOut = next
      paint()
    },
    signal,
  })

  /** One press: signs in, and comes back here, or starts the purchase. */
  function draw(event?: MouseEvent, shown = shownDrawAmounts(event?.currentTarget)) {
    const { ready, authenticated, user, wallet } = session()
    if (!ready) return
    manuallyPressed = true
    const account =
      walletScope() ??
      ((wallet.kind === "unselected" || wallet.kind === "creating") && user?.id
        ? { user: user.id, address: null }
        : null)
    if (authenticated && !account) return
    clearTimeout(walletWaitTimer)
    if (event?.isTrusted) drawAudio.activate()
    const button = event?.currentTarget
    drawWhenReady = {
      press: { at: Date.now(), account, shown },
      owner: account,
      event,
      button,
    }
    continueDraw()
  }
  /** Not enough SOL for one draw. Pressing the draw again while the sheet leaves starts over. */
  function addSol() {
    const { event, button } = pressed ?? {}
    const trigger = button instanceof HTMLElement ? button : machine.querySelector("button")!
    openDeposit(event, { trigger, open: draw, onPress: () => drawAudio.activate() })
  }
  function continueDraw() {
    const pending = drawWhenReady
    if (!pending || pending.selecting || signal.aborted) return
    const discard = () => {
      if (drawWhenReady !== pending) return
      drawWhenReady = undefined
      clearTimeout(walletWaitTimer)
      restDrawAudio()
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
    if (!authenticated || owner.user !== (user?.id ?? null)) return discard()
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
    if (state?.own) return discard()
    connectionNotice?.()
    clearTimeout(walletWaitTimer)
    pending.selecting = !scope
    if (scope) drawWhenReady = undefined
    const revision = pageDrawRevision
    pressed = pending
    void flow
      .draw(() => {
        if (signal.aborted || pageDrawRevision !== revision) return "differentAccount"
        if (scope) {
          if (!sameDrawAccount(owner, walletScope())) return "differentAccount"
        } else if (drawWhenReady !== pending || session().user?.id !== owner.user) {
          return "differentAccount"
        }
        return !pending.connectionExpired &&
          pressIsCurrent(pending.press, Date.now(), pending.connectionMs)
          ? null
          : "expired"
      }, pending.press.shown)
      .finally(() => {
        if (pending.selecting) discard()
      })
  }

  function onState(next: PurchaseState) {
    const timedOut =
      next.after?.kind === "signatureTimeout" && state?.after?.kind !== next.after.kind
    if (state?.own && (!next.own || next.own.unread)) {
      const speaker = drawAudio
      // Delivery takes the speaker synchronously just after the purchase is cleared.
      queueMicrotask(() => {
        if (drawAudio === speaker) speaker.rest()
      })
    }
    state = next
    show(next)
    if (timedOut) {
      const trigger = pressed?.button instanceof HTMLElement ? pressed.button : null
      const visible = trigger?.getClientRects().length ? trigger : machine.querySelector("button")
      visible?.focus({ preventScroll: true })
    }
    const signature = next.own?.signature
    if (!signature || signature === purchased) return
    purchased = signature
    emit("operation_start", { operation: "draw", transaction_mode: "on_chain" })
    receipt("remember", "draw", signature)
  }

  function startFlow() {
    const scope = walletScope()
    if (signal.aborted || scope === current) return
    if (current) restDrawAudio()
    current = scope
    running?.abort()
    connectionNotice?.()
    running = new AbortController()
    const flowSignal = AbortSignal.any([signal, running.signal])
    void runFlow(scope, flowSignal).catch((error: unknown) => {
      if (flowSignal.aborted) return
      restDrawAudio()
      console.error(error)
      onState({ ...initialPurchase, pool: "unreadable" })
    })
  }
  async function runFlow(scope: ReturnType<typeof walletScope>, flowSignal: AbortSignal) {
    // Selecting a wallet starts its own flow, but the buyer's connection can finish across that change.
    const connectionSignal = scope ? flowSignal : AbortSignal.any([signal, buyerLifetime.signal])
    // A finished reveal belongs to the wallet that drew it.
    reveal?.dispose()
    reveal = null
    flow = undefined
    const active = () => !flowSignal.aborted && walletScope() === scope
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
      awaitingClaim = undefined
      drawWhenReady = undefined
      clearTimeout(walletWaitTimer)
    }
    purchased = source.start.own?.signature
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
        connectWallet(walletOpens) {
          if (wallet && session().wallet.signer?.address === wallet) return
          const request = pressed
          if (!request) return
          return connectForDraw(request, walletOpens)
        },
      },
      price: price ?? 0,
      start: { ...source.start, rentReturns: !!document.documentElement.dataset.rentReturns },
      signal: flowSignal,
      hidden: () => document.hidden,
      onChange(next) {
        // Two refusals in a row can also mean that the site builds its quotes wrong.
        if (next.held && !state?.held && next.after?.kind === "refused")
          reportError(new Error("Two purchases in a row were refused"))
        onState(next)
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
    document.addEventListener("visibilitychange", () => document.hidden || resume(), {
      signal: flowSignal,
    })
    void source.replaced?.then(() => {
      if (!active()) return
      current = undefined
      startFlow()
    })
    if (source.unchecked) void source.checkBlock(source.unchecked)
    if (wallet) await readBalance(wallet).catch(() => {})
    if (active()) continueDraw()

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
        drawWhenReady = undefined
        restDrawAudio()
        return "mismatch"
      }
      request.owner = selected
      request.selecting = false
      continueDraw()
      return result
    }

    function deliver(result: SavedPurchase, seen: () => void) {
      if (!active()) return
      awaitingClaim = undefined
      drawWhenReady = undefined
      clearTimeout(walletWaitTimer)
      if (purchased) receipt("confirm", "draw", purchased)
      let check: BlockCheck = result.check ?? { kind: "checking" }
      let card: ReturnType<typeof purchaseResultCard> | undefined
      const again = (event: MouseEvent) => {
        const shown = shownDrawAmounts(event.currentTarget)
        reveal?.close()
        if (event.isTrusted) drawAudio.activate()
        draw(undefined, shown)
      }
      beginOpening(
        scope,
        result.ticket,
        Promise.resolve({
          tier: prizeOf(result.serial).tier,
          renderCard: () => (card = purchaseResultCard(result, check, again, flowSignal)),
        }),
        seen,
      )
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
    id: string,
    result: Promise<PackResult | null>,
    seen: () => void,
  ) {
    const page = location.href
    const isCurrent = () =>
      !signal.aborted &&
      machine.isConnected &&
      reveal === opening &&
      walletScope() === owner &&
      location.href.split("#")[0] === page.split("#")[0]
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
      const button = machine.querySelector<HTMLButtonElement>("button:not(:disabled)")
      if (button?.getClientRects().length) button.focus({ preventScroll: true })
    }
    reveal?.close()
    const speaker = drawAudio
    drawAudio = packSpeaker()
    const opening = presentPackReveal(
      { id, result },
      {
        speaker,
        isCurrent,
        onResultShown: seen,
        onOpeningDone: (withoutResult) => {
          if (withoutResult)
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) focusDraw()
            })
        },
        onResultClose: focusDraw,
      },
    )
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
        drawWhenReady = undefined
        clearTimeout(walletWaitTimer)
      }
      pressed = undefined
      awaitingClaim = undefined
      running?.abort()
      running = undefined
      flow = undefined
      current = undefined
      purchased = undefined
      connectionNotice?.()
      connectionNotice = undefined
      reveal?.dispose()
      reveal = null
      restDrawAudio()
      state = undefined
      onState(initialPurchase)
    }
    if (!ready) return
    if (authenticated) bindFirstDrawWallet(awaitingClaim, walletScope())
    startFlow()
    continueDraw()
  })
  signal.addEventListener("abort", off, { once: true })
  if (linkedIntent) {
    const noticeOnly = linkedIntent.noticeOnly === true || !pressIsCurrent(linkedIntent)
    const claim = noticeOnly ? Promise.resolve(false) : claimLinkedDraw(linkedIntent)
    void claim.then((claimed) => {
      if (signal.aborted || manuallyPressed) return
      const pending = awaitingClaim
      awaitingClaim = undefined
      if (!pending) return restDrawAudio()
      const expired = Date.now() >= drawDeadline(pending)
      if (!claimed && !noticeOnly && !expired) return restDrawAudio()
      drawWhenReady = { press: pending, owner: pending.account, noticeOnly: noticeOnly || expired }
      continueDraw()
    })
  }
}
