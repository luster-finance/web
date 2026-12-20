import { errorDetails } from "../errors"
import type { browserPaidPurchase } from "../gacha/paid-purchase"
import { prizeOf } from "../gacha/prizes"
import { asset, coinDisplayName } from "../inventory/v3"
import { h, short } from "../ui"
import { txLink } from "../v3/view"
import type { PackResult } from "./pack-reveal"

type Flow = ReturnType<typeof browserPaidPurchase>
type Outcome = NonNullable<Awaited<ReturnType<Flow["resume"]>>>
type Delivery = Extract<Outcome, { status: "delivered" }>

const messages = {
  ready: "",
  pending: "Waiting for purchase confirmation.",
  admitted: "Purchase confirmed. Waiting for your coin.",
  delivered: "Coin received.",
  refundable: "Purchase expired. Refund is available.",
  refundPendingClaim: "Refund confirmed. Waiting for the principal to return.",
  refunded: "Principal returned.",
} satisfies Record<Outcome["status"], string>

export function mountFixedCheckout({
  flow,
  payment,
  fixture,
  machine,
  stickyButton,
  signal,
  beginOpening,
}: {
  flow: Flow
  payment: Parameters<Flow["purchase"]>[0]
  fixture: boolean
  machine: HTMLElement
  stickyButton: HTMLButtonElement
  signal: AbortSignal
  beginOpening: (id: string, result: Promise<PackResult>) => void
}) {
  let outcome: Outcome | null = null
  let busy = false
  let error: string | null = null
  let retry = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let opened: string | undefined
  const transaction = (signature: string, label: string) =>
    fixture ? h("span", {}, label, " ", short(signature)) : txLink(signature, label)
  const action = h("div")
  const alert = h("div")
  const status = h("p", { role: "status" })
  const transactions = h("div")
  const proof = h(
    "details",
    { className: "proof", hidden: true },
    h("summary", {}, "Proof"),
    transactions,
  )
  const stickyProgress = h("span", { hidden: true, ariaHidden: "true" }, "Checking purchase…")
  const button = h("button", {
    type: "button",
    className: "btn btn-primary btn-draw",
    onclick: () => {
      if (busy) return
      const current = outcome
      if (retry) void check(() => flow.resume())
      else if (current?.status === "refunded" || current?.status === "delivered") {
        void check(async () => {
          await flow.startNext(current.target.ticket)
          outcome = null
          proof.open = false
          return flow.purchase(payment)
        })
      } else if (!current || current.status === "ready") void check(() => flow.purchase(payment))
    },
  })
  stickyButton.after(stickyProgress)
  machine.replaceChildren(
    action,
    fixture ? h("p", { className: "notice" }, "Simulated purchase. No transaction is sent.") : "",
    alert,
    status,
    proof,
  )

  signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
  stickyButton.onclick = () => button.click()

  function reward(current: Delivery) {
    const serial = current.settlement.position
    const coin = asset(serial)
    const name = coinDisplayName(coin)
    const tier = prizeOf(serial).tier
    return {
      tier,
      renderCard: () => ({
        name,
        title: h("h2", {}, name),
        content: h(
          "section",
          { className: "result-card", ariaLabel: "Draw result" },
          h(
            "div",
            { className: "result-img" },
            h("img", {
              src: `/inventory/v3/images/${coin.image}`,
              width: 320,
              height: 320,
              alt: name,
            }),
          ),
          h("p", {}, "Coin received"),
          h(
            "details",
            { className: "proof" },
            h("summary", {}, "Proof"),
            h("p", {}, "Ticket ", short(current.target.ticket)),
            h("p", {}, "Recipient ", short(current.target.buyer)),
            h("p", {}, transaction(current.admission.signature, "Purchase")),
            h("p", {}, transaction(current.settlement.signature, "Transfer")),
          ),
        ),
        actions: h(
          "div",
          {},
          h("a", { className: "btn btn-secondary", href: "/profile" }, "Your coins"),
        ),
      }),
    }
  }

  function render() {
    if (signal.aborted) return
    const current = outcome
    const final = current?.status === "refunded" || current?.status === "delivered"
    const canBuy = !current || current.status === "ready"
    const label = busy ? "" : retry ? "Try again" : final || canBuy ? "Draw now" : ""
    if (label) {
      if (button.textContent !== label) button.textContent = label
      if (!action.contains(button)) action.append(button)
    } else button.remove()
    action.hidden = !label
    stickyButton.hidden = !label
    stickyButton.disabled = !label
    stickyProgress.hidden = !!label
    stickyButton.textContent = label
    alert.replaceChildren(
      ...(error ? [h("p", { className: "notice error", role: "alert" }, error)] : []),
    )
    alert.hidden = !error
    const message =
      current && current.status !== "ready"
        ? messages[current.status]
        : busy
          ? "Checking purchase…"
          : ""
    if (status.textContent !== message) status.textContent = message
    status.hidden = !message

    const ticket = current && current.status !== "ready" ? current : null
    proof.hidden = !ticket
    if (!ticket) proof.open = false
    const signature =
      ticket && (ticket.status === "pending" ? ticket.signature : ticket.admission.signature)
    const details = h(
      "div",
      {},
      ticket &&
        h(
          "p",
          {},
          "Ticket ",
          h(
            "span",
            { dataset: { testid: "fixed-ticket", ticket: ticket.target.ticket } },
            short(ticket.target.ticket),
          ),
        ),
      signature && h("p", {}, transaction(signature, "Purchase")),
      current?.status === "refunded" &&
        h("p", {}, transaction(current.claimSignature, "Refund claim")),
    )
    if (!transactions.isEqualNode(details)) transactions.replaceChildren(...details.childNodes)
  }

  async function check(operation: () => Promise<Outcome | null>, silent = false) {
    if (busy || signal.aborted) return
    clearTimeout(timer)
    busy = true
    if (!silent) {
      error = null
      render()
    }
    try {
      outcome = await operation()
      error = null
      retry = false
      if (signal.aborted) return
      if (outcome?.status === "delivered" && opened !== outcome.target.ticket) {
        opened = outcome.target.ticket
        beginOpening(opened, Promise.resolve(reward(outcome)))
      }
    } catch (cause) {
      if (signal.aborted) return
      const { message, code } = errorDetails(cause)
      retry = code !== 4001 && !/^(wallet cancelled|user rejected the request\.?)$/i.test(message)
      error = retry
        ? "The purchase could not be checked. Try again to check the same draw."
        : "Signature cancelled. Nothing was sent."
    } finally {
      busy = false
      render()
      if (
        !signal.aborted &&
        outcome &&
        outcome.status !== "ready" &&
        outcome.status !== "delivered" &&
        outcome.status !== "refunded"
      )
        timer = setTimeout(() => void check(() => flow.resume(), true), 1000)
    }
  }

  void check(() => flow.resume())
}
