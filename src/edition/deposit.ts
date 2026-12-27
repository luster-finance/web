import { isAddress } from "@solana/addresses"

import { clusters, SOLANA_DEVNET } from "../clusters"
import { copyButton } from "../copy-button"
import type { DrawShortfall } from "../gacha/purchase"
import { fetchRpc } from "../gacha/purchase-rpc"
import { setText } from "../i18n/browser"
import { onSession, session } from "../privy"
import { ReadCache, SHARED_READ_MS } from "../read-cache"
import { ext, h, short } from "../ui"
import { isEmbeddedClient } from "../wallet-access"
import { walletScope } from "../wallet-scope"
import { openSheet, type Sheet, type SheetHandoff } from "./sheet"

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
  const kind = recipientKind(scope)
  const { authenticated, user } = session()
  const page = location.pathname
  const rpc = clusters.devnet.rpc
  const genesis = clusters.devnet.genesisHash
  const lifetime = new AbortController()
  const { signal } = lifetime
  const sameRecipient = () =>
    walletScope() === scope &&
    session().authenticated === authenticated &&
    session().user?.id === user?.id &&
    recipientKind(scope) === kind &&
    clusters.devnet.rpc === rpc &&
    clusters.devnet.genesisHash === genesis &&
    location.pathname === page
  const isCurrent = () => !signal.aborted && sheet.isOpen && sameRecipient()
  const shortfall = kind ? draw?.shortfall : undefined
  let initial = shortfall?.balance ?? null
  let pending: AbortController | undefined
  let leftTab = false
  let lastReturn = -Infinity
  const amount = h("b")
  const requirement = draw && kind ? h("p", { className: "deposit-requirement" }) : null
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
  const sheet: Sheet = openSheet(
    "Add SOL",
    h(
      "div",
      { className: "deposit-body" },
      requirement,
      kind && scope
        ? fundingMethods(scope.address, kind, signal, isCurrent)
        : [
            h(
              "p",
              {},
              scope && !isEmbeddedClient(session().wallet.account?.client)
                ? "Switch to the selected account and Solana Devnet in your wallet."
                : "Confirm your trading wallet for Solana Devnet in Profile.",
            ),
            profileLink(),
          ],
    ),
    {
      title: "Add SOL",
      actions: h(
        "div",
        { className: "deposit-footer" },
        kind &&
          h(
            "p",
            { className: "deposit-balance" },
            h("span", { className: "fine" }, "Balance"),
            amount,
          ),
        kind && status,
        h("div", { className: "deposit-footer-buttons" }, kind && check, back),
      ),
      onClose: () => lifetime.abort(),
      opener:
        handoff?.trigger ??
        (event?.currentTarget instanceof HTMLElement ? event.currentTarget : undefined),
      handoff,
    },
  )
  const invalidate = () => {
    if (!sameRecipient()) sheet.dispose()
  }
  const off = onSession(invalidate)
  if (signal.aborted) off()
  else signal.addEventListener("abort", off, { once: true })
  document.addEventListener("luster-route", invalidate, { signal })
  document.addEventListener("luster-leave", () => sheet.dispose(), { signal })
  window.addEventListener("popstate", invalidate, { signal })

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
    invalidate()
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
  if (!kind) return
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
  document.addEventListener("visibilitychange", onReturn, { signal })
  window.addEventListener(
    "blur",
    () => {
      leftTab = true
    },
    { signal },
  )
  window.addEventListener("focus", onReturn, { signal })
  showBalance(initial)
  if (!shortfall) void confirm(true)
}
