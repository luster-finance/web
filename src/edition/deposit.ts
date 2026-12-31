import { clusters } from "../clusters"
import { copyButton } from "../copy-button"
import type { DrawShortfall } from "../gacha/purchase"
import { fetchRpc } from "../gacha/purchase-rpc"
import { setText } from "../i18n/browser"
import { onSession, session } from "../privy"
import { ReadCache, SHARED_READ_MS } from "../read-cache"
import { ext, h, short } from "../ui"
import { walletScope } from "../wallet-scope"
import { externalDepositGuide } from "./deposit-guide"
import { depositRequirement } from "./deposit-requirement"
import { depositTarget } from "./deposit-target"
import { drawTab } from "./draw-intent"
import { clearLinkedDrawIntent } from "./free-draw-intent"
import { openSheet, type SheetHandoff } from "./sheet"
import { solAmount, solBalance } from "./wallet-balance-display"

type Scope = NonNullable<ReturnType<typeof walletScope>>
type BalanceReading = { value: number }
type BalanceEntry = {
  cache: ReadCache<BalanceReading>
  rpc: string
  // Keep the last verification's identity even when a failed read hides its value.
  verified?: BalanceReading
  failed?: boolean
}
const balances = new WeakMap<Scope, BalanceEntry>()

/** No answer yet is undefined; a failed read is null. */
export function walletBalance() {
  const scope = walletScope()
  const entry = scope && balances.get(scope)
  if (entry?.rpc !== clusters.devnet.rpc) return undefined
  return entry.failed ? null : entry.verified?.value
}

function balanceEntry(scope: Scope, rpc: string) {
  const current = balances.get(scope)
  if (current?.rpc === rpc) return current
  const entry: BalanceEntry = { cache: new ReadCache<BalanceReading>(3000), rpc }
  balances.set(scope, entry)
  return entry
}

function storeSheetBalance(scope: Scope, rpc: string, reading: BalanceReading | null) {
  const cache = new ReadCache<BalanceReading>(3000)
  if (reading) void cache.read(rpc, async () => reading)
  balances.set(scope, { cache, rpc, verified: reading ?? undefined, failed: reading === null })
  document.dispatchEvent(new Event("luster-balance"))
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
  { signal }: { signal?: AbortSignal } = {},
) {
  const scope = walletScope()
  if (scope?.address !== address) return null
  const rpc = clusters.devnet.rpc
  const entry = balanceEntry(scope, rpc)
  const accepts = () =>
    !signal?.aborted &&
    walletScope() === scope &&
    clusters.devnet.rpc === rpc &&
    balances.get(scope) === entry
  let reading: BalanceReading
  try {
    reading = await entry.cache.read(
      rpc,
      async () => ({
        value: await fetchBalance(rpc, address, AbortSignal.timeout(SHARED_READ_MS)),
      }),
      reuse,
    )
  } catch (error) {
    if (!accepts()) return null
    if (!entry.failed) {
      entry.failed = true
      document.dispatchEvent(new Event("luster-balance"))
    }
    throw error
  }
  if (!accepts()) return null
  if (entry.failed || entry.verified !== reading) {
    entry.failed = false
    entry.verified = reading
    document.dispatchEvent(new Event("luster-balance"))
  }
  return reading.value
}

function fundingMethods(address: string, signal: AbortSignal, isCurrent: () => boolean) {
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
    h("b", {}, "Luster wallet"),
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
      "Open your sending wallet and choose a different account from the recipient. Confirm Solana Devnet, native SOL, and the full recipient address before sending.",
    ),
    h(
      "p",
      { className: "fine" },
      "If the sending wallet cannot select Solana Devnet, see how to get test SOL.",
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

function depositContext() {
  const scope = walletScope()
  const current = session()
  const { ready, authenticated, user, wallet } = current
  const { rpc, genesisHash } = clusters.devnet
  const target = depositTarget(current, scope?.address)
  return {
    scope,
    target,
    connection: wallet.kind,
    client: wallet.account?.client,
    signer: wallet.signer?.label,
    ready,
    authenticated,
    user: user?.id,
    rpc,
    genesisHash,
  }
}

type DepositContext = ReturnType<typeof depositContext>

function sameDepositContext(before: DepositContext, now: DepositContext) {
  return (
    before.scope === now.scope &&
    before.target.kind === now.target.kind &&
    before.connection === now.connection &&
    before.client === now.client &&
    before.signer === now.signer &&
    before.ready === now.ready &&
    before.authenticated === now.authenticated &&
    before.user === now.user &&
    before.rpc === now.rpc &&
    before.genesisHash === now.genesisHash
  )
}

function canConfirmDeposit(context: DepositContext) {
  return context.ready && context.authenticated && context.target.kind !== "unresolved"
}

export function openDeposit(
  event?: MouseEvent,
  handoff?: SheetHandoff,
  draw?: { shortfall?: DrawShortfall },
) {
  const tab = drawTab()
  const navigation = !draw && tab.drawLinkNavigation
  // A sheet opened while the same page is on the way can follow it even after the Draw has been cancelled.
  const arrival =
    navigation && navigation.source === location.href && new URL(navigation.target).pathname === "/"
      ? navigation
      : undefined
  if (!draw) {
    clearLinkedDrawIntent()
    document.dispatchEvent(new Event("luster-deposit-press"))
  }
  let context: DepositContext | undefined = depositContext()
  let page = location.pathname
  let historyReturn: string | undefined
  const lifetime = new AbortController()
  const { signal } = lifetime
  const isCurrent = () =>
    !signal.aborted &&
    sheet.isOpen &&
    location.pathname === page &&
    context !== undefined &&
    sameDepositContext(context, depositContext())
  const shortfall = draw?.shortfall
  let initial: number | null = null
  let pending: AbortController | undefined
  let methods: AbortController | undefined
  let leftTab = false
  let lastReturn = -Infinity
  const amount = h("b")
  const shortage = h("b")
  const shortageDetail = h("p")
  const requirement = draw
    ? h("div", { className: "deposit-requirement" }, shortage, shortageDetail)
    : null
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
  const checkAgain = h(
    "button",
    {
      type: "button",
      className: "btn btn-secondary",
      onclick() {
        const next = depositContext()
        if (context || location.pathname !== page || !canConfirmDeposit(next)) return
        context = next
        showRecipient()
        const nextControl = check.isConnected ? check : back
        nextControl.focus({ preventScroll: true })
      },
    },
    "Check again",
  )
  const profileLink = (label = "Go to Profile") =>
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
      label,
    )
  const content = h("div", { className: "deposit-body" })
  const buttons = h("div", { className: "deposit-footer-buttons" }, back)
  const actions = h("div", { className: "deposit-footer" }, buttons)
  const balance = h(
    "p",
    { className: "deposit-balance" },
    h("span", { className: "fine" }, "Balance"),
    amount,
  )

  const sheet = openSheet("Add SOL", content, {
    title: "Add SOL",
    actions,
    onClose: () => lifetime.abort(),
    opener:
      handoff?.trigger ??
      (event?.currentTarget instanceof HTMLElement ? event.currentTarget : undefined),
    fallbackFocus: arrival
      ? () => document.querySelector<HTMLElement>(".account > button, .menu-trigger")
      : undefined,
    handoff,
  })
  if (arrival) sheet.dialog.dataset.depositHandoff = ""
  const update = (arrived = false) => {
    if (!sheet.isOpen) return
    if (!arrival && location.pathname !== page) return sheet.dispose()
    if (!context) return
    const now = depositContext()
    if (sameDepositContext(context, now) && (!arrived || canConfirmDeposit(now))) return
    if (!arrival) return sheet.dispose()
    const focused = document.activeElement
    context = undefined
    showRecipient()
    if (focused && !focused.isConnected) checkAgain.focus({ preventScroll: true })
  }
  const off = onSession(() => update())
  if (signal.aborted) off()
  else signal.addEventListener("abort", off, { once: true })
  document.addEventListener(
    "luster-route",
    () => {
      if (!sheet.isOpen) return
      if (location.pathname === page) return update()
      const destination = location.href
      if (destination === arrival?.target && tab.drawLinkNavigation === arrival) {
        page = location.pathname
        return update(true)
      }
      if (!arrival) return sheet.dispose()
      // A cached Back can commit before this sheet's popstate listener sees it.
      requestAnimationFrame(() => {
        if (location.href !== destination) return
        if (historyReturn === destination) sheet.close(undefined, "opener")
        else sheet.dispose()
      })
    },
    { signal },
  )
  document.addEventListener("luster-leave", () => sheet.dispose(), { signal })
  window.addEventListener(
    "popstate",
    () => {
      if (location.pathname === page) {
        historyReturn = undefined
      } else if (arrival) {
        historyReturn = location.href
      } else {
        update()
      }
    },
    { capture: true, signal },
  )

  function showRecipient() {
    pending?.abort()
    pending = undefined
    methods?.abort()
    methods = undefined
    balance.remove()
    status.remove()
    check.remove()
    checkAgain.remove()
    check.removeAttribute("aria-disabled")
    setText(check, "Check balance")
    setText(status, "")
    initial = null
    if (!context) {
      content.replaceChildren(h("p", {}, "Confirm your Solana Devnet wallet to see the recipient."))
      buttons.prepend(checkAgain)
      return
    }
    const { target } = context
    if (target.kind === "embedded") {
      methods = new AbortController()
      const visibleContext = context
      content.replaceChildren(
        ...fundingMethods(
          target.address,
          AbortSignal.any([signal, methods.signal]),
          () => context === visibleContext && isCurrent(),
        ),
      )
    } else if (target.kind === "external-connected" || target.kind === "external-unconfirmed") {
      content.replaceChildren(
        ...externalDepositGuide(target, profileLink("Check connection in Profile")),
      )
    } else {
      content.replaceChildren(
        h("p", {}, "Confirm your trading wallet for Solana Devnet in Profile."),
        profileLink(),
      )
    }
    if (requirement) content.prepend(requirement)
    if (target.kind === "embedded" || target.kind === "external-connected") {
      actions.prepend(balance, status)
      buttons.prepend(check)
      initial = shortfall?.balance ?? null
      showBalance(shortfall?.balance)
      if (!shortfall) void confirm(true)
    } else {
      showBalance(null)
    }
  }

  function showBalance(value: number | null | undefined) {
    setText(amount, solBalance(value ?? null))
    if (!requirement) return
    const reading = depositRequirement(shortfall?.required, value)
    setText(shortage, reading.kind === "short" ? "You do not have enough SOL to draw." : "")
    setText(
      shortageDetail,
      reading.kind === "short"
        ? `You need ${reading.amount} more to draw.`
        : {
            checking: "Checking balance…",
            "balance-unavailable": "Balance unavailable",
            "requirement-unavailable": "Draw requirement unavailable",
            met: "",
          }[reading.kind],
    )
  }
  function showSharedBalance(value: number | null) {
    showBalance(value)
    initial ??= value
    setText(status, "")
    setText(check, value === null ? "deposit.retry" : "Check balance")
  }
  async function confirm(opening = false, returning = false) {
    update()
    if (!context) return
    const { scope, rpc, target } = context
    if (!scope || (pending && !returning) || !isCurrent()) return
    if (target.kind !== "embedded" && target.kind !== "external-connected") return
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
    const entry = balanceEntry(scope, rpc)
    const previousVerification = entry.verified
    const canPublish = () =>
      balances.get(scope) === entry && entry.verified === previousVerification
    try {
      // This is a new read, independent of the menu and purchase caches. Closing this sheet only cancels its read.
      const value = await fetchBalance(rpc, scope.address, requestSignal)
      if (!accepts()) return
      if (!canPublish()) {
        showSharedBalance(walletBalance() ?? null)
        return
      }
      storeSheetBalance(scope, rpc, { value })
      showBalance(value)
      setText(check, "Check balance")
      const baseline = initial
      initial ??= value
      if (opening) {
        setText(status, "")
        return
      }
      const increased = baseline !== null && value > baseline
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
      else if (increased) setText(status, `Balance increased by ${solAmount(value - baseline)}.`)
      else
        setText(
          status,
          baseline === null
            ? "Balance updated."
            : "No balance increase yet. Check your sending wallet.",
        )
    } catch {
      if (!accepts()) return
      // A newer verified read, even of the same amount, supersedes this failure.
      if (canPublish()) storeSheetBalance(scope, rpc, null)
      else {
        const shared = walletBalance()
        if (typeof shared === "number") {
          showSharedBalance(shared)
          return
        }
      }
      showBalance(null)
      setText(check, "deposit.retry")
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

  document.addEventListener("visibilitychange", onReturn, { signal })
  window.addEventListener("blur", () => (leftTab = true), { signal })
  window.addEventListener("focus", onReturn, { signal })
  showRecipient()
}
