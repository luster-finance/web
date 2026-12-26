import { clusters } from "../clusters"
import type { BlockCheck } from "../gacha/block-check"
import { within } from "../gacha/deadline"
import type { verifySavedProof } from "../gacha/purchase-evidence"
import type { SavedPurchase } from "../gacha/purchase-record"
import { proofLimits } from "../gacha/purchase-view"
import { asset, coinDisplayName } from "../inventory/v3"
import { h, number, short } from "../ui"
import { addressLink } from "../v3/view"
import { mountDrawCost } from "./draw-cost"
import { drawResultFrame, resultPrize } from "./machine"
import { watchDrawProof, type ProofStatus } from "./proof-recheck"

const support = "support@luster.finance"

/** The coin a purchase delivered. `showCheck` replaces the block check in place, whenever its answer arrives. */
export function purchaseResultCard(
  result: SavedPurchase,
  check: BlockCheck,
  again?: (event: MouseEvent) => void,
  feeSignal?: AbortSignal,
  readDrawProof?: () => ReturnType<typeof verifySavedProof>,
) {
  const { serial } = result
  const line = (tone: "ok" | "pending" | "bad", text: string) =>
    h(
      "li",
      { className: tone },
      h("span", { ariaHidden: "true" }, { ok: "✓", pending: "–", bad: "✗" }[tone]),
      h("span", {}, text),
    )
  const row = (label: string, value: Node | string) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))

  const checks = h("ul", { className: "checks draw-checks" })
  const slot = row("Purchase slot", number(result.slot))
  const facts = h(
    "dl",
    { className: "facts" },
    row("Receipt", addressLink(result.ticket)),
    row("Block value", short(result.blockValue)),
    slot,
  )
  const proof = h(
    "details",
    { className: "proof" },
    h("summary", {}, "purchase.proof"),
    checks,
    facts,
    h(
      "p",
      { className: "proof-limits" },
      proofLimits(!!document.documentElement.dataset.rentReturns),
    ),
  )
  const source = again && feeSignal && document.getElementById("result-draw-cost-source")
  const amounts = source ? (source.cloneNode(true) as HTMLElement) : undefined
  if (amounts) amounts.id = "result-draw-cost"
  const drawAgain =
    again &&
    h(
      "button",
      {
        type: "button",
        className: "btn btn-primary",
        ariaDescribedBy: amounts?.id,
        onclick: again,
      },
      "Draw again",
    )
  const coins = h("a", { className: "btn btn-secondary", href: "/profile" }, "Your coins")

  const matched = "Block value matches 2 network providers"
  let block = check
  const checkProof =
    readDrawProof ?? (result.purchaseSignature ? () => within(20_000, readProof()) : undefined)
  let proofStatus: ProofStatus = checkProof ? "checking" : "verified"
  const proofLines = () => {
    switch (proofStatus) {
      case "checking":
        return line("pending", "Checking draw proof…")
      case "unavailable":
        return line("pending", "Proof not verified. History unavailable")
      case "mismatch":
        return line("bad", "Draw proof doesn’t match the purchase")
      case "verified":
        return line("ok", "Draw calculation verified with Luster’s proof")
    }
  }
  async function readProof() {
    const { rpc } = clusters.devnet
    const [{ Connection }, { verifySavedProof }] = await Promise.all([
      import("@solana/web3.js"),
      import("../gacha/purchase-evidence"),
    ])
    return verifySavedProof(new Connection(rpc, { disableRetryOnRateLimit: true }), result)
  }
  if (checkProof)
    watchDrawProof(proof, checkProof, (status) => {
      proofStatus = status
      showCheck(block)
    })
  function lines({ kind }: BlockCheck) {
    const verified = proofLines()
    const received = line("ok", `Received by your wallet ${short(result.buyer)}`)
    switch (kind) {
      case "checking":
        return [
          verified,
          // As many lines as the usual answer takes in this language and width, so nothing below it moves.
          h("li", { ariaHidden: "true" }, h("span"), h("span", { className: "sk" }, matched)),
          received,
        ]
      case "matched":
        return [verified, line("ok", matched), received]
      case "unchecked":
        return [
          verified,
          line(
            "pending",
            // Nothing reassures under a proof that contradicts the purchase.
            proofStatus === "mismatch"
              ? "This device didn’t get the same block value from 2 network providers."
              : "This device didn’t get the same block value from 2 network providers. Your draw result and coin won’t change.",
          ),
          received,
        ]
      case "mismatched":
        return [
          line("bad", "Block value doesn’t match"),
          line("pending", "The draw was calculated with the value that doesn’t match"),
          received,
        ]
    }
  }

  let contradicted = false
  function showCheck(next: BlockCheck) {
    block = next
    checks.replaceChildren(...lines(next))
    if ((next.kind !== "mismatched" && proofStatus !== "mismatch") || contradicted) return
    contradicted = true
    if (next.kind === "mismatched")
      slot.before(row("Provider value", next.value === null ? "—" : short(next.value)))
    proof.before(
      h(
        "div",
        { className: "notice error" },
        h(
          "p",
          { role: "alert" },
          h(
            "span",
            {},
            proofStatus === "mismatch" ? "purchase.proofMismatch" : "purchase.blockMismatch",
          ),
          h("span", {}, "purchase.unconfirmed"),
        ),
        h(
          "a",
          { className: "support-link", href: "mailto:" + support },
          "purchase.contact",
          h("span", {}, support),
        ),
      ),
    )
    proof.open = true
    if (drawAgain && document.activeElement === drawAgain) coins.focus({ preventScroll: true })
    drawAgain?.remove()
    amounts?.remove()
  }

  const card = drawResultFrame(
    coinDisplayName(asset(serial)),
    serial,
    [...resultPrize(serial, result.poolBefore), proof],
    drawAgain && h("div", {}, amounts, drawAgain, coins),
  )
  showCheck(check)
  return {
    ...card,
    showCheck,
    onOpen() {
      if (amounts?.isConnected && feeSignal) void mountDrawCost(amounts, feeSignal)
    },
  }
}
