import { percent, prizeOf } from "../gacha/prizes.ts"
// Views of the draw on Market: recent pulls, the reveal, the result with its proof and how a draw is decided.
// Tiers and values are demo data (src/gacha/prizes.ts) and every value on screen says so.
import { displayYen as yen } from "../i18n/browser"
import { asset } from "../inventory/v3.ts"
import { ago, h, pad2, short } from "../ui.ts"
import { addressLink, tierLabel, txLink } from "../v3/view.ts"

const imagePath = (file: string) => `/inventory/v3/images/${file}`
export const thumb = (serial: number, size = 40) =>
  h("img", {
    className: "thumb pending",
    onload: (event: Event) => (event.currentTarget as HTMLImageElement).classList.remove("pending"),
    src: `/images/coins/${asset(serial).design}-320.webp`,
    alt: "",
    width: size,
    height: size,
    loading: "lazy",
  })

export interface RecentDraw {
  signature: string
  serial: number
  blockTime: number | null
}
/** The items of the recent-pulls strip. Each one opens its coin. */
export function recentPulls(draws: RecentDraw[], open: (serial: number) => void, now = Date.now()) {
  if (!draws.length) return [h("li", { className: "pull-note" }, "No pulls yet. Be the first.")]
  return draws.map((draw) => {
    const coin = asset(draw.serial),
      prize = prizeOf(draw.serial)
    return h(
      "li",
      {},
      h(
        "button",
        { type: "button", className: "pull", onclick: () => open(draw.serial) },
        thumb(draw.serial, 36),
        h(
          "span",
          { className: "pull-text" },
          h("b", {}, `${coin.designName} #${pad2(draw.serial)}`),
          h(
            "small",
            {},
            tierLabel(prize.tier, prize.tierName),
            draw.blockTime ? " " + ago(now - draw.blockTime * 1000) : "",
          ),
        ),
        h(
          "span",
          { className: "pull-value", dataset: { jpy: String(prize.valueJpy) } },
          yen(prize.valueJpy),
        ),
      ),
    )
  })
}

export function fairness(addresses: { program: string; pool: string; collection: string }) {
  const step = (title: string, text: string) => h("li", {}, h("b", {}, title + " "), text)
  return [
    h("h2", {}, "Nobody picks the coin"),
    h(
      "ol",
      { className: "how" },
      step(
        "The prizes exist first.",
        "All 100 coins were minted before any draw. A draw moves one.",
      ),
      step(
        "Your place is fixed first.",
        "Your request records a receipt and asks ORAO VRF for a random value in one transaction.",
      ),
      step("Oracles sign the value.", "Neither you nor Luster can choose it or retry it."),
      step(
        "A public rule picks the coin.",
        "Every coin left is equally likely. This page repeats the calculation and shows whether it matches.",
      ),
    ),
    h(
      "p",
      { className: "fine" },
      "Program ",
      addressLink(addresses.program),
      " · Pool ",
      addressLink(addresses.pool),
      " · Collection ",
      addressLink(addresses.collection),
    ),
  ]
}

export type Beat = "sealed" | "randomness" | "handover" | "reveal"
/** The reveal stage: a sealed disc that turns while the draw runs and flips to the coin once it is known. */
export function stage(beat: Beat, text: string, serial?: number | null) {
  const coin = beat === "reveal" && serial ? asset(serial) : null
  return h(
    "div",
    { className: "reveal", dataset: { beat } },
    h(
      "div",
      { className: "disc", ariaHidden: "true" },
      h("span", { className: "ring" }),
      h(
        "span",
        { className: "faces" },
        h("span", { className: "face sealed" }, h("i", {})),
        h(
          "span",
          { className: "face coin" },
          coin ? h("img", { src: imagePath(coin.image), alt: "", width: 320, height: 320 }) : "",
        ),
      ),
    ),
    h("p", { className: "reveal-text", role: "status" }, text),
  )
}

export interface ResultView {
  serial: number
  name?: string
  asset: string
  owner?: string
  replayed: number | null
  receipt: string
  randomness: string
  sequence: number
  requestSig?: string
  settleSig: string | null
  /** Coins in the pool when this draw settled, from the receipt. */
  poolBefore?: number | null
  ownerOk: boolean
  replayOk: boolean
}
type Indexed = { slot?: number; from?: string | null; to?: string | null; pending?: boolean } | null

export function resultCard(
  v: ResultView,
  indexed: Indexed,
  poolNow: number | null,
  again: () => void,
) {
  const coin = asset(v.serial),
    prize = prizeOf(v.serial)
  const check = (ok: boolean | null, text: string) =>
    h(
      "li",
      { className: ok ? "ok" : ok === null ? "pending" : "bad" },
      h("span", { ariaHidden: "true" }, ok ? "✓ " : ok === null ? "… " : "✗ "),
      text,
    )
  const row = (label: string, ...value: (Node | string)[]) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))
  return h(
    "section",
    { className: "result-card", ariaLabel: "Draw result", dataset: { tier: prize.tier } },
    h(
      "div",
      { className: "result-img" },
      h("img", {
        src: imagePath(coin.image),
        alt: `${v.name ?? coin.name}, illustrative photo of a fictional coin`,
        width: 320,
        height: 320,
      }),
    ),
    h("p", { className: "result-tier" }, tierLabel(prize.tier, prize.tierName)),
    h("h2", {}, v.name ?? coin.name),
    h(
      "p",
      { className: "prize-value" },
      h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
      " demo value",
      v.poolBefore ? ` · 1 of ${v.poolBefore}, a ${percent(1 / v.poolBefore)} chance` : "",
    ),
    h(
      "ul",
      { className: "checks" },
      check(v.replayOk, `Selection replayed from ORAO: #${v.replayed ?? "—"}`),
      check(v.ownerOk, `Owner is your wallet ${short(v.owner)}`),
      check(
        indexed?.slot ? true : null,
        indexed?.slot
          ? `Transfer indexed at slot ${indexed.slot.toLocaleString("en-US")}`
          : "Waiting for the index",
      ),
    ),
    h(
      "details",
      { className: "proof" },
      h("summary", {}, "Proof"),
      h(
        "dl",
        { className: "facts" },
        row("Asset", addressLink(v.asset)),
        row("Receipt", addressLink(v.receipt), ` · queue position ${v.sequence + 1}`),
        row("Randomness", addressLink(v.randomness), " (ORAO VRF)"),
        row("Request", v.requestSig ? txLink(v.requestSig) : "—"),
        row("Transfer", v.settleSig ? txLink(v.settleSig) : "settled by another wallet"),
        row(
          "Pool",
          v.poolBefore ? `${v.poolBefore} before → ${poolNow ?? "…"} now` : `${poolNow ?? "…"} now`,
        ),
      ),
    ),
    h(
      "p",
      { className: "actions" },
      h(
        "button",
        { type: "button", className: "btn btn-primary", onclick: again },
        "Draw again · Free",
      ),
      h("a", { className: "btn btn-secondary", href: "/profile" }, "Your coins"),
    ),
  )
}
