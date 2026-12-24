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
import { onSession, reconnectWallet, session, signIn } from "../privy.ts"
import { showToast } from "../toast"
import { h, loads } from "../ui.ts"
import { events, inventory, indexPoll, latestPool, latestPulls } from "../v3/api.ts"
import { availableIn, indexedPool } from "../v3/pool"
import type { Inventory } from "../v3/types"
import { walletScope } from "../wallet-scope"
import { bindCoinGrid } from "./coin-grid"
import { openCoin } from "./coin-sheet.ts"
import { invalidateBalance, openDeposit, readBalance } from "./deposit"
import { prepareDrawAudio } from "./draw-audio"
import { takeLinkedDrawAudio } from "./free-draw-intent"
import { pullItem, type RecentDraw } from "./machine.ts"
import { packSpeaker } from "./pack-opening/audio-context"
import {
  presentPackReveal,
  type PackDraw,
  type PackResult,
  type PackReveal,
  type PackWait,
} from "./pack-reveal"
import { purchasePanel } from "./purchase-panel"
import { purchaseResultCard } from "./purchase-result"
import { purchaseSource } from "./purchase-source"
import { clearPurchaseToast } from "./purchase-toast"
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

/** Whether this visit comes from a Draw now button on another page, which the draw then continues. */
function cameToDraw() {
  try {
    const pending = JSON.parse(sessionStorage.getItem("luster-open-free") ?? "null") as {
      at: number
      source: string
      target: string
    } | null
    sessionStorage.removeItem("luster-open-free")
    const elapsed = pending ? Date.now() - pending.at : -1
    return (
      pending?.target === location.href &&
      elapsed >= 0 &&
      elapsed < 30000 &&
      (pending.source === "/profile" || /^(?:\/market|\/coins\/\d+)\/?$/.test(pending.source))
    )
  } catch {
    return false
  }
}

export default function market(signal: AbortSignal) {
  const machine = slot("m-action"),
    machinePack = slot("m-stage"),
    evBox = slot("m-ev"),
    leftBox = slot("m-left"),
    recentBox = slot("m-recent"),
    fresh = slot("m-fresh")
  const path = location.pathname
  // A press that has to wait: for the sign-in it opened, or for the page this visit came from.
  let drawWhenReady = cameToDraw()
  // Guests have no buyer ID. A signed-in buyer without a Privy ID can still have a pending draw.
  let buyerId: string | null | undefined
  let buyerLifetime = new AbortController()
  let drawAudio = (drawWhenReady && takeLinkedDrawAudio()) || packSpeaker()
  prepareDrawAudio(signal)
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
  let keyboardFocus = false
  const inputEvents = { capture: true, signal }
  document.addEventListener("pointerdown", () => (keyboardFocus = false), inputEvents)
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.metaKey || event.altKey || event.ctrlKey) return
      if (!["Tab", "Enter", " ", "Escape"].includes(event.key)) return
      keyboardFocus = true
      for (const control of document.querySelectorAll("[data-pack-pointer-focus]"))
        control.removeAttribute("data-pack-pointer-focus")
    },
    inputEvents,
  )
  function focusControl(control: HTMLElement) {
    control.toggleAttribute("data-pack-pointer-focus", !keyboardFocus)
    control.focus({ preventScroll: true })
  }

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
  let sourceFailed = false
  let state: PurchaseState | undefined
  let current: ReturnType<typeof walletScope> | undefined
  let running: AbortController | undefined
  // The same press keeps its lift while wallet selection replaces the purchase flow.
  let walletHandoff: AbortSignal | undefined
  let connectionNotice: (() => void) | undefined
  function leave() {
    if (walletHandoff) cancelWalletHandoff()
    else restDrawAudio()
  }
  signal.addEventListener("abort", leave, { once: true })
  window.addEventListener("pagehide", leave, { signal })
  window.addEventListener(
    "popstate",
    () => {
      if (location.pathname !== path) cancelWalletHandoff()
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
  function draw(event?: MouseEvent) {
    const { ready, authenticated, wallet } = session()
    if (!ready) return
    if (!authenticated) {
      if (event?.isTrusted) drawAudio.activate()
      const speaker = drawAudio
      void signIn(() => {
        drawWhenReady = true
        continueDraw()
      }).then(
        (signedIn) => {
          if (!signedIn) speaker.rest()
        },
        () => speaker.rest(),
      )
      return
    }
    // The unselected wallet's active connection already owns this press.
    if (!current && wallet.kind === "connecting") return
    if (!flow || (!current && wallet.kind !== "unselected")) {
      drawWhenReady = true
      if (sourceFailed) {
        clearPurchaseToast()
        startFlow(true)
      }
      return
    }
    drawWhenReady = false
    if (event) pressed = { event, button: event.currentTarget }
    if (resumePurchase(false, event?.isTrusted) || state?.own || state?.checking) return
    if (current) walletHandoff = undefined
    if (event?.isTrusted) drawAudio.activate()
    connectionNotice?.()
    void flow.draw()
  }
  /** Not enough SOL for one draw. Pressing the draw again while the sheet leaves starts over. */
  function addSol() {
    const { event, button } = pressed
    const trigger = button instanceof HTMLElement ? button : machine.querySelector("button")!
    openDeposit(event, { trigger, open: draw, onPress: () => drawAudio.activate() })
  }
  function continueDraw() {
    if (location.pathname !== path) return cancelWalletHandoff()
    if (!drawWhenReady || signal.aborted || !session().ready) return
    const { authenticated, wallet } = session()
    if (authenticated && (!flow || (!current && wallet.kind !== "unselected"))) return
    drawWhenReady = false
    if (!state?.own) draw()
  }

  function cancelWalletHandoff() {
    if (!walletHandoff) return
    walletHandoff = undefined
    drawWhenReady = false
    // The old wallet was waiting to connect. Its next state must not stop the same speaker again.
    if (state?.own?.stage === "wallet") state = { ...state, own: null }
    delete machinePack.dataset.purchaseLift
    restDrawAudio()
  }

  function onState(next: PurchaseState, panel?: Parameters<typeof show>[1]) {
    const timedOut =
      next.after?.kind === "signatureTimeout" && state?.after?.kind !== next.after.kind
    if (state?.own && (!next.own || next.own.unread) && !walletHandoff) {
      const speaker = drawAudio
      // Delivery takes the speaker synchronously just after the purchase is cleared.
      queueMicrotask(() => {
        if (drawAudio === speaker) speaker.rest()
      })
    }
    if (next.own?.stage === "preparing" && state?.own?.stage !== "preparing") {
      machinePack.dataset.purchaseLift = ""
      void import("./pack-opening/opening").catch(reportError)
    } else if (!next.own && !walletHandoff) delete machinePack.dataset.purchaseLift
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
      if (location.pathname !== path) return cancelWalletHandoff()
      const asked = drawWhenReady || !!walletHandoff
      drawWhenReady = false
      walletHandoff = undefined
      sourceFailed = true
      restDrawAudio()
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
    if (!walletHandoff) delete machinePack.dataset.purchaseLift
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
      drawWhenReady = false
      walletHandoff = undefined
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
        connectWallet(walletOpens) {
          if (wallet && session().wallet.signer?.address === wallet) return
          walletOpens()
          if (!wallet) walletHandoff = connectionSignal
          return reconnectWallet(connectionSignal).then((result) => {
            if (wallet) return result
            if (walletHandoff !== connectionSignal) return "cancelled"
            if (result === "connected" && !connectionSignal.aborted) {
              drawWhenReady = true
              continueDraw()
            } else {
              walletHandoff = undefined
              delete machinePack.dataset.purchaseLift
            }
            return result
          })
        },
      },
      price: price ?? 0,
      start: source.start,
      signal: flowSignal,
      hidden: () => document.hidden,
      onChange(next) {
        if (!active()) return
        // Two refusals in a row can also mean that the site builds its quotes wrong.
        if (next.held && !state?.held && next.after?.kind === "refused")
          reportError(new Error("Two purchases in a row were refused"))
        const live = pending?.live ?? false
        if (
          pending &&
          !pending.seen &&
          (next.own?.stage === "refunding" ||
            next.after?.kind === "refused" ||
            next.after?.kind === "refunded")
        ) {
          pending.failed = true
          pending.result.resolve(null)
          if (!live && !pending.fallback) {
            pending = undefined
            onVisible = undefined
            stopShowTimer()
          }
        }
        if (live) reveal?.unread(!!next.own?.unread && !next.checking)
        onState(next, {
          tell: !live && !(pending && next.own?.unread && !pending.closed && !pending.fallback),
          unseen: !!pending?.ready,
        })
        const ticket = next.own?.ticket
        if (ticket && !pending && next.own?.stage !== "refunding") {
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
        if (!wasClosed && entry.ready && canReopen(entry)) notifyDelivery(entry)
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
          entry.live = false
          entry.fallback = true
          delete machinePack.dataset.purchaseLift
          if (state) show(state, { unseen: entry.ready })
        },
        () => {
          entry.seen?.()
          if (pending === entry) {
            pending = undefined
            paintPending()
          }
        },
        (waiting) => {
          entry.live = false
          entry.fallback = false
          if (!active() || pending !== entry) return
          stopShowTimer()
          onVisible = undefined
          delete machinePack.dataset.purchaseLift
          entry.waiting = waiting
          entry.closed = true
          if (entry.failed) {
            pending = undefined
            if (state) show(state)
            focusPurchase()
          } else if (entry.ready) {
            if (canReopen(entry)) notifyDelivery(entry)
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

    function deliver(result: SavedPurchase, seen: () => void) {
      if (!active()) return
      drawWhenReady = false
      if (result.ticket === openedElsewhere) return
      const entry = pending?.id === result.ticket ? pending : (pending = pendingPack(result.ticket))
      if (entry.ready) return
      if (purchased) receipt("confirm", "draw", purchased)
      let check: BlockCheck = result.check ?? { kind: "checking" }
      let card: ReturnType<typeof purchaseResultCard> | undefined
      const again = (event: MouseEvent) => {
        reveal?.close()
        if (event.isTrusted) drawAudio.activate()
        draw()
      }
      entry.seen = seen
      entry.ready = true
      paintPending()
      entry.result.resolve({
        tier: prizeOf(result.serial).tier,
        renderCard: () => (card = purchaseResultCard(result, check, again)),
      })
      if (entry.closed) {
        if (canReopen(entry)) notifyDelivery(entry)
      } else if (!entry.live && showTimer === undefined) displayPending(entry)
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
      void source
        .indexDelivery()
        .catch(() => {})
        .then(loadIndex)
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
    const nextBuyerId = authenticated ? (user?.id ?? null) : undefined
    const buyerChanged = buyerId !== undefined && buyerId !== nextBuyerId
    if (buyerChanged) {
      buyerLifetime.abort()
      buyerLifetime = new AbortController()
    }
    buyerId = nextBuyerId
    const lostWallet = current != null && walletScope() !== current
    if (buyerChanged || lostWallet) {
      drawWhenReady = false
      walletHandoff = undefined
      pressed = {}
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
      restDrawAudio()
      state = undefined
      onState(initialPurchase)
    }
    if (!ready) return
    startFlow()
    continueDraw()
  })
  signal.addEventListener("abort", off, { once: true })
}
