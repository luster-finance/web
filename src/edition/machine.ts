// Views of the draw page ("the machine"): what is in the prize pool, how likely each prize is, what one draw is
// worth on average, the reveal, and the result with its proof. Drop rates come from the on-chain availability
// bitmap. Tiers and values are demo data (src/gacha/prizes.ts) and every value on screen says so.
import {
  percent,
  prizeOf,
  yen,
  type DesignOdds,
  type PoolOdds,
  type TierOdds,
} from "../gacha/prizes.ts"
import { asset } from "../inventory/v3.ts"
import { ago, h, number, pad2, short } from "../ui.ts"
import { addressLink, tierLabel, txLink } from "../v3/view.ts"

const imagePath = (file: string) => `/inventory/v3/images/${file}`
const meter = (rate: number, tier: string) =>
  h(
    "span",
    { className: "rate-bar", dataset: { tier }, ariaHidden: "true" },
    h("i", { style: `width:${Math.max(rate * 100, rate > 0 ? 1.5 : 0).toFixed(2)}%` }),
  )
const range = (tier: TierOdds) =>
  tier.minJpy === tier.maxJpy ? yen(tier.minJpy) : `${yen(tier.minJpy)} – ${yen(tier.maxJpy)}`

/** Name, coins left, expected value and ticket price. `odds` is null until the pool has been read. */
export function summary(odds: PoolOdds | null, pending: number | null) {
  const fact = (label: string, value: string) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))
  return h(
    "div",
    { className: "machine-summary" },
    h("p", { className: "label-md" }, "EDITION V3 MACHINE"),
    h(
      "p",
      { className: "ev" },
      h("b", {}, odds?.expectedJpy == null ? "—" : yen(odds.expectedJpy)),
      h("span", {}, "expected value per draw"),
      h("span", { className: "demo-tag" }, "DEMO VALUES"),
    ),
    h(
      "dl",
      { className: "machine-facts" },
      fact("In the pool", odds ? `${odds.left} of ${odds.size}` : "—"),
      fact("Ticket", "Free on Devnet"),
      fact("In queue", pending == null ? "—" : number(pending)),
    ),
  )
}

/** One row per tier: value range, share of the pool as a bar, percentage and the exact count behind it. */
export function dropRates(odds: PoolOdds | null, pending: number | null) {
  const rows = odds
    ? odds.tiers.map((tier) =>
        h(
          "li",
          {},
          tierLabel(tier.id, tier.name),
          h("span", { className: "rate-range" }, range(tier)),
          meter(tier.rate, tier.id),
          h("b", {}, percent(tier.rate)),
          h("small", {}, `${tier.left} of ${odds.left}`),
        ),
      )
    : [h("li", { className: "pending" }, "Reading the pool…")]
  return h(
    "section",
    { className: "rates", ariaLabelledby: "rates-title" },
    h("h3", { id: "rates-title", className: "label-md" }, "DROP RATES"),
    h("ul", {}, rows),
    h(
      "p",
      { className: "fine" },
      "Every coin left in the pool is equally likely, so rates move as coins are drawn. ",
      pending
        ? `${pending} earlier draw${pending === 1 ? " is" : "s are"} waiting in the queue and will each take one coin first.`
        : "",
    ),
  )
}

function coinList(design: DesignOdds) {
  const left = new Set(design.left)
  return h(
    "details",
    { className: "pool-coins" },
    h("summary", {}, `All ${design.serials.length} coins`),
    h(
      "ul",
      {},
      design.serials.map((serial) =>
        h(
          "li",
          { className: left.has(serial) ? "" : "gone" },
          h("a", { href: `/coins/${pad2(serial)}` }, asset(serial).name),
          h("span", {}, left.has(serial) ? "In the pool" : "Drawn"),
        ),
      ),
    ),
  )
}

function designCard(design: DesignOdds) {
  const gone = design.left.length === 0
  return h(
    "article",
    { className: "prize" + (gone ? " gone" : ""), dataset: { tier: design.tier } },
    h(
      "div",
      { className: "prize-img" },
      h("img", {
        src: imagePath(design.image),
        srcset: `/images/coins/${design.id}-320.webp 320w, ${imagePath(design.image)} 600w`,
        sizes: "(max-width: 760px) 40vw, 180px",
        alt: `${design.name}, illustrative photo of a fictional coin`,
        loading: "lazy",
        width: 320,
        height: 320,
      }),
    ),
    h(
      "div",
      { className: "prize-body" },
      h("p", { className: "label-md" }, `${design.metal} · ${design.denomination}`),
      h("h4", {}, design.name),
      h("p", { className: "prize-culture" }, design.culture),
      h(
        "p",
        { className: "prize-value" },
        h("b", {}, yen(design.valueJpy)),
        h("span", {}, "demo value"),
      ),
      h(
        "p",
        { className: "prize-left" },
        meter(design.left.length / design.serials.length, design.tier),
        gone
          ? "All drawn"
          : `${design.left.length} of ${design.serials.length} left · ${percent(design.rate)}`,
      ),
      coinList(design),
    ),
  )
}

/** Every prize, highest tier first. */
export function prizePool(odds: PoolOdds) {
  return odds.tiers.map((tier) =>
    h(
      "section",
      { className: "tier", dataset: { tier: tier.id }, ariaLabel: `${tier.name} tier` },
      h(
        "div",
        { className: "tier-head" },
        tierLabel(tier.id, tier.name),
        h("span", { className: "tier-range" }, range(tier)),
        h(
          "span",
          { className: "tier-rate" },
          h("b", {}, percent(tier.rate)),
          ` · ${tier.left} of ${odds.left} coins`,
        ),
      ),
      h("div", { className: "prizes" }, tier.designs.map(designCard)),
    ),
  )
}

export interface RecentDraw {
  signature: string
  serial: number
  blockTime: number | null
}
export function recentDraws(draws: RecentDraw[] | null, now = Date.now()) {
  if (!draws) return h("p", { className: "muted" }, "Reading recent draws…")
  if (!draws.length) return h("p", { className: "muted" }, "No draws yet. The first one is yours.")
  return h(
    "ul",
    { className: "rows recent" },
    draws.map((draw) => {
      const coin = asset(draw.serial),
        prize = prizeOf(draw.serial)
      return h(
        "li",
        {},
        h("img", {
          className: "thumb",
          src: `/images/coins/${coin.design}-320.webp`,
          alt: "",
          width: 40,
          height: 40,
          loading: "lazy",
        }),
        h(
          "span",
          { className: "grow" },
          h("a", { href: `/coins/${pad2(draw.serial)}` }, coin.name),
          h("br"),
          tierLabel(prize.tier, prize.tierName),
          h("small", {}, ` · ${yen(prize.valueJpy)} demo value`),
        ),
        h("time", {}, draw.blockTime ? ago(now - draw.blockTime * 1000) : ""),
        txLink(draw.signature, "Transaction"),
      )
    }),
  )
}

export function fairness(addresses: { program: string; pool: string; collection: string }) {
  const step = (title: string, text: string) => h("li", {}, h("b", {}, title + " "), text)
  return h(
    "section",
    { className: "method", id: "fairness" },
    h(
      "div",
      {},
      h("p", { className: "eyebrow" }, "HOW A DRAW IS DECIDED"),
      h("h2", {}, "Nobody picks the coin."),
      h(
        "p",
        { className: "fine" },
        "Program ",
        addressLink(addresses.program),
        " · Prize pool ",
        addressLink(addresses.pool),
        " · Collection ",
        addressLink(addresses.collection),
      ),
    ),
    h(
      "ol",
      { className: "how" },
      step(
        "The prizes exist first.",
        "All 100 coins were minted before any draw and are held by the pool account. A draw never mints: it moves one of these coins.",
      ),
      step(
        "Your place is fixed before the randomness exists.",
        "Your request records a receipt with your queue position and asks ORAO VRF for a random value in the same transaction.",
      ),
      step(
        "ORAO's oracles sign the random value.",
        "A quorum of independent oracle keys answers on chain. Neither you nor Luster can choose or retry it.",
      ),
      step(
        "A public rule turns it into one coin.",
        "The program maps the value onto the coins still in the pool, each equally likely, and transfers that coin to you. This page repeats the calculation in your browser and shows whether it matches.",
      ),
    ),
  )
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

export function resultCard(v: ResultView, indexed: Indexed, poolNow: number | null) {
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
    h(
      "div",
      {},
      h(
        "p",
        { className: "eyebrow" },
        `YOU DREW #${pad2(v.serial)} · `,
        tierLabel(prize.tier, prize.tierName),
      ),
      h("h2", { className: "h-md" }, v.name ?? coin.name),
      h(
        "p",
        { className: "prize-value" },
        h("b", {}, yen(prize.valueJpy)),
        h("span", {}, "demo value"),
        v.poolBefore
          ? h(
              "span",
              {},
              ` · 1 of ${v.poolBefore} coins in the pool, a ${percent(1 / v.poolBefore)} chance`,
            )
          : "",
      ),
      h(
        "p",
        {},
        "This coin was minted before your draw and moved from the prize pool to your wallet. It is the same asset shown in the pool, not a new mint.",
      ),
      h(
        "ul",
        { className: "checks" },
        check(
          v.replayOk,
          `Selection replayed from ORAO's output: serial ${v.replayed ?? "—"} (receipt says ${v.serial})`,
        ),
        check(v.ownerOk, `On-chain owner is your wallet ${short(v.owner)}`),
        check(
          indexed?.slot ? true : null,
          indexed?.slot
            ? `Index recorded the transfer at slot ${indexed.slot.toLocaleString("en-US")}: ${short(indexed.from)} (pool) → ${short(indexed.to)}`
            : indexed?.pending
              ? "The index has not recorded the transfer yet"
              : "Waiting for the index to record the transfer",
        ),
      ),
      h(
        "details",
        { className: "proof" },
        h("summary", {}, "Proof details"),
        h(
          "dl",
          { className: "facts" },
          row("Asset", addressLink(v.asset, v.asset)),
          row("Receipt", addressLink(v.receipt), ` · queue position ${v.sequence + 1}`),
          row("Randomness", addressLink(v.randomness), " (ORAO VRF)"),
          row("Request tx", v.requestSig ? txLink(v.requestSig) : "—"),
          row("Transfer tx", v.settleSig ? txLink(v.settleSig) : "settled by another wallet"),
          row(
            "Prize pool",
            v.poolBefore
              ? `${v.poolBefore} before → ${poolNow ?? "…"} now (index)`
              : `${poolNow ?? "…"} now`,
          ),
        ),
      ),
      h(
        "p",
        { className: "actions" },
        h("a", { className: "btn-secondary", href: `/coins/${pad2(v.serial)}` }, "View coin"),
        h("a", { className: "btn-secondary", href: "/portfolio" }, "Your portfolio"),
      ),
    ),
  )
}
