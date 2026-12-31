import { ext, h } from "../ui"
import type { DepositTarget } from "./deposit-target"

type ExternalTarget = Extract<
  DepositTarget,
  { kind: "external-connected" | "external-unconfirmed" }
>

export function externalDepositGuide(target: ExternalTarget, profileLink: HTMLAnchorElement) {
  const connected = target.kind === "external-connected"
  return [
    h(
      "div",
      { className: "deposit-recipient" },
      h("p", { className: "fine" }, "Trading wallet"),
      h(
        "p",
        { className: "deposit-chain" },
        "Target network",
        h("br"),
        "Solana Devnet",
        h("br"),
        "Native SOL",
      ),
      h("b", {}, connected ? `Connected wallet (${target.label})` : "External wallet"),
    ),
    h(
      "div",
      {},
      h("p", {}, "The network selected in your wallet is unconfirmed."),
      connected ? null : h("p", {}, "Could not verify the recipient."),
    ),
    h(
      "section",
      { className: "deposit-method" },
      h("h3", {}, "Check your wallet network"),
      h(
        "p",
        { className: "fine" },
        target.guide?.instructions ?? "Look for Solana Devnet in your wallet settings.",
      ),
      h("p", { className: "fine" }, "If your wallet does not offer Solana Devnet, stop here."),
      target.guide ? ext(target.guide.url, "Wallet setup guide", "btn btn-secondary") : null,
      profileLink,
    ),
  ]
}
