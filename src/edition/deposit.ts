import { isAddress } from "@solana/addresses"

import { clusters, SOLANA_DEVNET } from "../clusters"
import { copyButton } from "../copy-button"
import type { DrawShortfall } from "../gacha/purchase"
import { fetchRpc } from "../gacha/purchase-rpc"
import { setText } from "../i18n/browser"
import { onSession, reconnectWallet, refreshWalletNetwork, session } from "../privy"
import { ReadCache, SHARED_READ_MS } from "../read-cache"
import { ext, h, short } from "../ui"
import { isEmbeddedClient } from "../wallet-access"
import { walletScope } from "../wallet-scope"
import { openSheet, topSheet, type Sheet, type SheetHandoff } from "./sheet"

const balances = new WeakMap<
  NonNullable<ReturnType<typeof walletScope>>,
  {
    cache: ReadCache<number>
    rpc: string
    value: number | null
  }
>()
export function walletBalance() {
  const scope = walletScope()
  const entry = scope && balances.get(scope)
  return entry?.rpc === clusters.devnet.rpc ? entry.value : null
}

export function invalidateBalance(address: string) {
  const scope = walletScope()
  if (scope?.address === address) balances.delete(scope)
}

async function fetchBalance(rpc: string, address: string, signal: AbortSignal) {
  const response = await fetchRpc(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getBalance",
      params: [address, { commitment: "confirmed" }],
    }),
    signal,
  })
  const body: { result?: { value?: unknown } } = await response.json()
  const value = body.result?.value
  if (!response.ok || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Could not read the balance.")
  return value
}

export async function readBalance(
  address: string,
  reuse = true,
  { signal, onFailure }: { signal?: AbortSignal; onFailure?: () => void } = {},
) {
  const scope = walletScope()
  if (scope?.address !== address) return null
  const rpc = clusters.devnet.rpc
  let entry = balances.get(scope)
  if (entry?.rpc !== rpc) {
    entry = { cache: new ReadCache<number>(3000), rpc, value: null }
    balances.set(scope, entry)
  }
  const accepts = () =>
    !signal?.aborted &&
    walletScope() === scope &&
    clusters.devnet.rpc === rpc &&
    balances.get(scope) === entry
  let value: number
  try {
    value = await entry.cache.read(
      rpc,
      () => fetchBalance(rpc, address, AbortSignal.timeout(SHARED_READ_MS)),
      reuse,
    )
  } catch (error) {
    if (!accepts()) return null
    onFailure?.()
    throw error
  }
  if (!accepts()) return null
  if (entry.value !== value) {
    entry.value = value
    document.dispatchEvent(new Event("luster-balance"))
  }
  return value
}

export function solAmount(lamports: number | null) {
  if (lamports === null) return "— SOL"
  const whole = Math.floor(lamports / 1e9).toLocaleString("en-US")
  const fraction = String(lamports % 1e9)
    .padStart(9, "0")
    .replace(/0+$/, "")
  return (fraction ? whole + "." + fraction : whole) + " SOL"
}
/** Four decimals, as Profile shows a balance: 0.0915 SOL. */
export const solBalance = (lamports: number | null) =>
  lamports === null ? "— SOL" : (lamports / 1e9).toFixed(4) + " SOL"

function recipientKind(scope: ReturnType<typeof walletScope>) {
  const { ready, authenticated, wallet } = session()
  if (
    !ready ||
    !authenticated ||
    !scope ||
    wallet.account?.address !== scope.address ||
    !isAddress(scope.address) ||
    wallet.kind === "connecting" ||
    (wallet.signer && wallet.signer.address !== scope.address)
  )
    return null
  if (isEmbeddedClient(wallet.account.client)) return "Luster wallet"
  return wallet.signer?.chains?.includes(SOLANA_DEVNET) ? "External wallet" : null
}

function fundingMethods(
  address: string,
  kind: NonNullable<ReturnType<typeof recipientKind>>,
  signal: AbortSignal,
  isCurrent: () => boolean,
) {
  const full = h("code", {}, address)
  const addressDetails = h(
    "details",
    { className: "deposit-address" },
    h("summary", { className: "btn btn-secondary" }, "Show full address"),
    full,
  )
  const recipient = h(
    "div",
    { className: "deposit-recipient" },
    h("p", { className: "fine" }, "Recipient"),
    h("p", { className: "deposit-chain" }, "Solana Devnet", h("br"), "Native SOL"),
    h("b", {}, kind),
    h("code", { className: "deposit-short" }, short(address)),
    addressDetails,
  )
  const copyStatus = () => h("p", { className: "fine deposit-copy-status", role: "status" })
  const sendStatus = copyStatus()
  const faucetStatus = copyStatus()
  const copy = (className: string, feedback: HTMLElement) =>
    copyButton({
      value: address,
      label: "Copy address",
      className,
      isCurrent,
      signal,
      onResult: (copied) => setText(feedback, copied ? "Address copied" : "Copy failed"),
      showAddress() {
        addressDetails.open = true
        return full
      },
    })
  const transfer = h(
    "section",
    { className: "deposit-method", id: "deposit-transfer" },
    h("h3", {}, "Send from a Devnet wallet"),
    h(
      "p",
      { className: "fine" },
      "Use a different wallet with Devnet enabled. Select SOL and verify the recipient before sending.",
    ),
    copy("btn-primary", sendStatus),
    sendStatus,
  )
  const faucet = h(
    "section",
    { className: "deposit-method", id: "deposit-faucet", hidden: true },
    h("h3", {}, "Solana Foundation Faucet"),
    h(
      "p",
      { className: "fine" },
      "Copy the recipient address, select Devnet in the Faucet, and paste the address. The Faucet has limits and may be unavailable.",
    ),
    h(
      "div",
      { className: "deposit-method-actions" },
      copy("btn-secondary", faucetStatus),
      ext("https://faucet.solana.com/", "Open Faucet", "btn btn-primary"),
    ),
    faucetStatus,
  )
  faucet.addEventListener(
    "click",
    (event) => {
      if (!isCurrent()) event.preventDefault()
    },
    { signal },
  )
  const choose = (label: string, panel: HTMLElement) =>
    h(
      "button",
      {
        type: "button",
        ariaControls: panel.id,
        ariaExpanded: String(!panel.hidden),
        onclick() {
          for (const [button, method] of [
            [send, transfer],
            [get, faucet],
          ] as const) {
            method.hidden = panel !== method
            button.setAttribute("aria-expanded", String(panel === method))
          }
        },
      },
      label,
      h("span", { ariaHidden: "true" }, "›"),
    )
  const send = choose("Copy and send manually", transfer)
  const get = choose("Get test SOL", faucet)
  return [
    recipient,
    h(
      "div",
      { className: "deposit-methods" },
      h("div", { className: "deposit-choices" }, send, get),
      transfer,
      faucet,
    ),
  ]
}

export function openDeposit(
  event?: MouseEvent,
  handoff?: SheetHandoff,
  draw?: { shortfall?: DrawShortfall },
) {
  const scope = walletScope()
  let kind: ReturnType<typeof recipientKind> = recipientKind(scope)
  let reconnecting = false
  let checkingNetwork = false
  let mayConfirmNetwork = hasSelectedExternalSigner()
  const { authenticated, user } = session()
  const page = location.pathname
  const rpc = clusters.devnet.rpc
  const genesis = clusters.devnet.genesisHash
  const lifetime = new AbortController()
  const { signal } = lifetime
  const sameContext = () =>
    walletScope() === scope &&
    session().authenticated === authenticated &&
    session().user?.id === user?.id &&
    clusters.devnet.rpc === rpc &&
    clusters.devnet.genesisHash === genesis &&
    location.pathname === page
  const isOpenHere = () => !signal.aborted && sheet.isOpen && sameContext()
  const isCurrent = () => isOpenHere() && recipientKind(scope) === kind
  const shortfall = draw?.shortfall
  let initial = kind ? (shortfall?.balance ?? null) : null
  let pending: AbortController | undefined
  let leftTab = false
  let lastReturn = -Infinity
  const amount = h("b")
  const requirement = draw ? h("p", { className: "deposit-requirement" }) : null
  const status = h("p", { role: "status", className: "fine deposit-status" })
  const back = h(
    "button",
    {
      type: "button",
      className: "btn btn-secondary",
      onclick: (press: MouseEvent) => sheet.close(press),
    },
    draw ? "Back to draw" : "Back to page",
  )
  const check = h(
    "button",
    { type: "button", className: "btn btn-secondary", onclick: () => void confirm() },
    "Check balance",
  )
  const profileLink = () =>
    h(
      "a",
      {
        className: "btn btn-secondary",
        href: "/profile",
        onclick(press: MouseEvent) {
          if (
            page !== "/profile" ||
            press.button ||
            press.metaKey ||
            press.ctrlKey ||
            press.shiftKey ||
            press.altKey
          )
            return
          press.preventDefault()
          const wallet = document.getElementById("p-wallet")
          const target = wallet?.querySelector("[data-profile-reconnect]:enabled") ?? wallet
          sheet.dispose()
          if (target instanceof HTMLElement) target.focus()
        },
      },
      "Go to Profile",
    )
  const content = h("div", { className: "deposit-body" })
  const buttons = h("div", { className: "deposit-footer-buttons" }, back)
  const actions = h("div", { className: "deposit-footer" }, buttons)
  const guide = h("p")
  const connectionStatus = h("p", { role: "status", className: "fine" })
  const restore = h(
    "button",
    { type: "button", className: "btn btn-secondary", onclick: () => void reconnect() },
    "Reconnect wallet",
  )
  const network = h(
    "button",
    { type: "button", className: "btn btn-secondary", onclick: () => void checkNetwork() },
    "Check wallet network",
  )
  const canReconnect = () =>
    !!scope &&
    session().wallet.kind === "disconnected" &&
    !isEmbeddedClient(session().wallet.account?.client)
  let displayedGuide: "reconnect" | "network" | "profile" | undefined

  function hasSelectedExternalSigner() {
    const { wallet } = session()
    return (
      !!scope &&
      wallet.kind === "connected" &&
      wallet.account.address === scope.address &&
      wallet.signer.address === scope.address &&
      !isEmbeddedClient(wallet.account.client)
    )
  }

  function showGuide() {
    const mode =
      reconnecting || canReconnect()
        ? "reconnect"
        : hasSelectedExternalSigner()
          ? "network"
          : "profile"
    if (displayedGuide !== mode) {
      displayedGuide = mode
      setText(
        guide,
        mode === "reconnect"
          ? "Reconnect your trading wallet to add SOL."
          : scope && !isEmbeddedClient(session().wallet.account?.client)
            ? "Switch to the selected account and Solana Devnet in your wallet."
            : "Confirm your trading wallet for Solana Devnet in Profile.",
      )
      content.replaceChildren(guide)
      if (mode === "network") content.append(network)
      content.append(mode === "reconnect" ? restore : profileLink(), connectionStatus)
    }
    restore.setAttribute("aria-disabled", String(reconnecting))
    setText(restore, reconnecting ? "Reconnecting…" : "Reconnect wallet")
  }
  if (!kind) showGuide()

  const sheet: Sheet = openSheet("Add SOL", content, {
    title: "Add SOL",
    actions,
    onClose: () => lifetime.abort(),
    opener:
      handoff?.trigger ??
      (event?.currentTarget instanceof HTMLElement ? event.currentTarget : undefined),
    handoff,
  })
  const update = () => {
    const current = recipientKind(scope)
    if (!sameContext() || (kind && current !== kind)) return sheet.dispose()
    if (kind || !sheet.isOpen) return
    if (scope && current && mayConfirmNetwork && !reconnecting) {
      kind = current
      showRecipient(scope.address, kind, true)
      content.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true })
    } else showGuide()
  }
  const off = onSession(update)
  if (signal.aborted) off()
  else signal.addEventListener("abort", off, { once: true })
  document.addEventListener("luster-route", update, { signal })
  document.addEventListener("luster-leave", () => sheet.dispose(), { signal })
  window.addEventListener("popstate", update, { signal })

  async function checkNetwork() {
    if (!scope || !isOpenHere() || !hasSelectedExternalSigner() || checkingNetwork) return
    checkingNetwork = true
    mayConfirmNetwork = true
    network.setAttribute("aria-disabled", "true")
    try {
      await refreshWalletNetwork(scope.address, signal)
    } catch {
      // A wallet that cannot report its network leaves the recipient unconfirmed.
    } finally {
      checkingNetwork = false
      network.removeAttribute("aria-disabled")
      if (isOpenHere() && !kind) setText(connectionStatus, "Solana Devnet is not confirmed yet.")
    }
  }

  async function reconnect() {
    if (!isOpenHere() || reconnecting || !canReconnect()) return
    reconnecting = true
    mayConfirmNetwork = false
    setText(connectionStatus, "")
    showGuide()
    // Privy's wallet picker can render outside this dialog and needs to receive the buyer's press.
    sheet.setModal(false)
    const result = await reconnectWallet(signal)
    if (!isOpenHere()) return
    if (topSheet()) return sheet.dispose()
    reconnecting = false
    mayConfirmNetwork = result === "connected"
    sheet.setModal(true)
    update()
    if (kind || !sheet.isOpen) return
    content.querySelector<HTMLElement>("button, a")?.focus()
    if (result === "cancelled") setText(connectionStatus, "Wallet not connected")
    else if (result === "unavailable") setText(connectionStatus, "Couldn’t connect your wallet.")
    else if (result === "mismatch")
      setText(connectionStatus, "Switch to the selected account and Solana Devnet in your wallet.")
  }

  function showBalance(value: number | null) {
    setText(amount, solAmount(value))
    if (requirement)
      setText(
        requirement,
        shortfall && value !== null && value < shortfall.required
          ? `You need ${solAmount(shortfall.required - value)} more to draw.`
          : "For your draw",
      )
  }
  async function confirm(opening = false, returning = false) {
    update()
    if (!scope || !kind || (pending && !returning) || !isCurrent()) return
    pending?.abort()
    const request = (pending = new AbortController())
    check.setAttribute("aria-disabled", "true")
    setText(status, "Checking balance…")
    const timer = setTimeout(
      () => request.abort(new DOMException("Balance deadline", "TimeoutError")),
      SHARED_READ_MS,
    )
    const requestSignal = AbortSignal.any([signal, request.signal])
    const cancelTimer = () => clearTimeout(timer)
    requestSignal.addEventListener("abort", cancelTimer, { once: true })
    const accepts = () => pending === request && isCurrent()
    try {
      // This is a new read, independent of the menu and purchase caches. Closing this sheet only cancels its read.
      const value = await fetchBalance(rpc, scope.address, requestSignal)
      if (!accepts()) return
      const cache = new ReadCache<number>(3000)
      void cache.read(rpc, async () => value)
      balances.set(scope, { cache, rpc, value })
      document.dispatchEvent(new Event("luster-balance"))
      showBalance(value)
      if (opening) {
        initial = value
        setText(status, "")
        return
      }
      const increased = initial !== null && value > initial
      if (shortfall && value < shortfall.required)
        setText(
          status,
          increased
            ? "Balance increased. You still need more SOL to draw."
            : "You still need more SOL to draw.",
        )
      else if (shortfall)
        setText(
          status,
          increased
            ? "Balance increased. You can return to the draw."
            : "Balance meets the previous draw requirement.",
        )
      else if (increased) setText(status, `Balance increased by ${solAmount(value - initial!)}.`)
      else
        setText(
          status,
          initial === null
            ? "Balance updated."
            : "No balance increase yet. Check your sending wallet.",
        )
    } catch {
      if (!accepts()) return
      showBalance(null)
      setText(
        status,
        request.signal.aborted
          ? "Balance check timed out. Try again."
          : "Could not read the balance. Try again.",
      )
    } finally {
      cancelTimer()
      requestSignal.removeEventListener("abort", cancelTimer)
      if (pending === request) {
        pending = undefined
        check.removeAttribute("aria-disabled")
      }
    }
  }
  const onReturn = () => {
    if (document.hidden) {
      leftTab = true
      return
    }
    if (!leftTab && performance.now() - lastReturn < 300) return
    lastReturn = performance.now()
    const returning = leftTab
    leftTab = false
    void confirm(false, returning)
  }

  function showRecipient(
    address: string,
    confirmed: NonNullable<ReturnType<typeof recipientKind>>,
    refresh: boolean,
  ) {
    content.replaceChildren(...fundingMethods(address, confirmed, signal, isCurrent))
    if (requirement) content.prepend(requirement)
    actions.prepend(
      h("p", { className: "deposit-balance" }, h("span", { className: "fine" }, "Balance"), amount),
      status,
    )
    buttons.prepend(check)
    document.addEventListener("visibilitychange", onReturn, { signal })
    window.addEventListener("blur", () => (leftTab = true), { signal })
    window.addEventListener("focus", onReturn, { signal })
    showBalance(initial)
    if (refresh) void confirm(true)
  }
  if (kind && scope) showRecipient(scope.address, kind, !shortfall)
}
