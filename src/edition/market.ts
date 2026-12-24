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
    evBox = slot("m-ev"),
    leftBox = slot("m-left"),
    recentBox = slot("m-recent"),
    fresh = slot("m-fresh")
  // A press that has to wait: for the sign-in it opened, or for the page this visit came from.
  let drawWhenReady = cameToDraw()
  // Guests have no buyer ID. A signed-in buyer without a Privy ID can still have a pending draw.
  let buyerId: string | null | undefined
  let buyerLifetime = new AbortController()
  let drawAudio = (drawWhenReady && takeLinkedDrawAudio()) || packSpeaker()
  prepareDrawAudio(signal)
  const restDrawAudio = () => drawAudio.rest()
  signal.addEventListener("abort", restDrawAudio, { once: true })
  window.addEventListener("pagehide", restDrawAudio, { signal })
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
  let resumedPurchase = false
  let connectionNotice: (() => void) | undefined
  signal.addEventListener("abort", () => connectionNotice?.(), { once: true })
  /** The signature of the purchase on the page, which identifies it to the analytics. */
  let purchased: string | undefined
  /** The last press, and its button: an event forgets its button once it has been handled. */
  let pressed: { event?: MouseEvent; button?: EventTarget | null } = {}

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
  function draw(event?: MouseEvent) {
    const { ready, authenticated, wallet } = session()
    if (!ready) return
    if (event?.isTrusted) drawAudio.activate()
    if (!authenticated) {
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
    // The wallet's own flow is still loading.
    if (!flow || (!current && wallet.kind !== "unselected")) {
      drawWhenReady = true
      return
    }
    drawWhenReady = false
    connectionNotice?.()
    pressed = { event, button: event?.currentTarget }
    void flow.draw()
  }
  /** Not enough SOL for one draw. Pressing the draw again while the sheet leaves starts over. */
  function addSol() {
    const { event, button } = pressed
    const trigger = button instanceof HTMLElement ? button : machine.querySelector("button")!
    openDeposit(event, { trigger, open: draw, onPress: () => drawAudio.activate() })
  }
  function continueDraw() {
    if (!drawWhenReady || signal.aborted || !session().ready) return
    const { authenticated, wallet } = session()
    if (authenticated && (!flow || (!current && wallet.kind !== "unselected"))) return
    drawWhenReady = false
    if (!state?.own) draw()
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
      const trigger = pressed.button instanceof HTMLElement ? pressed.button : null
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
    resumedPurchase = false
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
    resumedPurchase = !!source.start.own
    if (resumedPurchase) drawWhenReady = false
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
          walletOpens()
          return reconnectWallet(connectionSignal).then((result) => {
            if (
              result === "connected" &&
              !wallet &&
              !connectionSignal.aborted &&
              !resumedPurchase
            ) {
              drawWhenReady = true
              continueDraw()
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

    function deliver(result: SavedPurchase, seen: () => void) {
      if (!active()) return
      drawWhenReady = false
      if (purchased) receipt("confirm", "draw", purchased)
      let check: BlockCheck = result.check ?? { kind: "checking" }
      let card: ReturnType<typeof purchaseResultCard> | undefined
      const again = (event: MouseEvent) => {
        reveal?.close()
        if (event.isTrusted) drawAudio.activate()
        draw()
      }
      beginOpening(
        scope,
        result.ticket,
        Promise.resolve({
          tier: prizeOf(result.serial).tier,
          renderCard: () => (card = purchaseResultCard(result, check, again)),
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
      void source
        .indexDelivery()
        .catch(() => {})
        .then(loadIndex)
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
      pressed = {}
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
    startFlow()
    continueDraw()
  })
  signal.addEventListener("abort", off, { once: true })
}
