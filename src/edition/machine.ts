import { percent, prizeOf } from "../gacha/prizes.ts"
// Views of the draw on Market: recent pulls, the reveal, the result with its proof and how a draw is decided.
// Tiers and values are demo data (src/gacha/prizes.ts) and every value on screen says so.
import { displayYen as yen } from "../i18n/browser"
import { asset, coinDisplayName } from "../inventory/v3.ts"
import { ago, h, short } from "../ui.ts"
import { addressLink, tierLabel, txLink } from "../v3/view.ts"
import { openSheet } from "./sheet"

const imagePath = (file: string) => `/inventory/v3/images/${file}`
// Loads at once: the box keeps its size and a placeholder until the image arrives, so nothing beside it moves.
export const thumb = (serial: number, size = 40) =>
  h("img", {
    className: "thumb pending",
    onload: (event: Event) => (event.currentTarget as HTMLImageElement).classList.remove("pending"),
    src: `/images/coins/${asset(serial).design}-320.webp`,
    alt: "",
    width: size,
    height: size,
  })

export interface RecentDraw {
  signature: string
  serial: number
  blockTime: number | null
}
/** One item of the recent-pulls ticker. It opens its coin. */
export function pullItem(draw: RecentDraw, open: (serial: number) => void, now = Date.now()) {
  const coin = asset(draw.serial),
    prize = prizeOf(draw.serial),
    name = coinDisplayName(coin),
    price = yen(prize.valueJpy),
    jpy = String(prize.valueJpy)
  return h(
    "li",
    { dataset: { signature: draw.signature } },
    h(
      "button",
      { type: "button", className: "pull", onclick: () => open(draw.serial) },
      thumb(draw.serial, 36),
      h(
        "span",
        { className: "pull-text", dataset: { name } },
        h("b", {}, name),
        h(
          "small",
          {},
          tierLabel(prize.tier, prize.tierName),
          draw.blockTime ? " " + ago(now - draw.blockTime * 1000) : "",
        ),
      ),
      h(
        "span",
        { className: "pull-price" },
        h("span", { className: "pull-value", dataset: { jpy } }, price),
        h("span", { ariaHidden: "true", dataset: { jpy } }, price),
      ),
    ),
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

export type ResultCard = {
  name: string
  title: HTMLHeadingElement
  content: HTMLElement
  actions?: HTMLElement
}

export function drawResultFrame(
  name: string,
  serial: number | null,
  body: (Node | string)[],
  actions?: HTMLElement,
): ResultCard {
  const art =
    serial === null
      ? h("img", { src: "/gacha/pack.webp", alt: "", width: 800, height: 1067 })
      : h("img", {
          src: imagePath(asset(serial).image),
          alt: `${name}, illustrative photo of a fictional coin`,
          width: 320,
          height: 320,
        })
  return {
    name,
    title: h("h2", {}, name),
    content: h(
      "section",
      {
        className: "result-card",
        ariaLabel: "Draw result",
        "data-tier": serial === null ? null : prizeOf(serial).tier,
      },
      h("div", { className: "result-img" }, art),
      body,
    ),
    actions,
  }
}

export function pullRow(
  title: string,
  image: HTMLElement,
  summary: (Node | string)[],
  open: () => void,
  meta: (Node | string)[] = [],
  label?: string,
) {
  return h(
    "li",
    {},
    image,
    h(
      "span",
      { className: "grow" },
      h(
        "button",
        { type: "button", className: "link-button", ariaLabel: label, onclick: open },
        title,
      ),
      h("br"),
      summary,
    ),
    meta,
  )
}

export function resultPrize(serial: number, poolBefore?: number | null) {
  const prize = prizeOf(serial)
  return [
    h(
      "p",
      { className: "result-tier" },
      tierLabel(prize.tier, prize.tierName),
      poolBefore ? h("span", { className: "result-odds" }, "1/" + poolBefore) : "",
    ),
    h(
      "p",
      { className: "prize-value" },
      h("b", { dataset: { jpy: String(prize.valueJpy) } }, yen(prize.valueJpy)),
      " demo value",
      poolBefore ? ` · 1 of ${poolBefore}, a ${percent(1 / poolBefore)} chance` : "",
    ),
  ]
}

export function resultCard(
  v: ResultView,
  indexed: Indexed,
  poolNow: number | null,
  again?: () => void,
  references: { address: (value: string) => Node; transaction: (value: string) => Node } = {
    address: addressLink,
    transaction: txLink,
  },
) {
  const name = coinDisplayName(asset(v.serial))
  const check = (ok: boolean | null, text: string) =>
    h(
      "li",
      { className: ok ? "ok" : ok === null ? "pending" : "bad" },
      h("span", { ariaHidden: "true" }, ok ? "✓ " : ok === null ? "… " : "✗ "),
      text,
    )
  const row = (label: string, ...value: (Node | string)[]) =>
    h("div", {}, h("dt", {}, label), h("dd", {}, value))
  const body = [
    ...resultPrize(v.serial, v.poolBefore),
    h(
      "details",
      { className: "proof" },
      h("summary", {}, "Proof"),
      h(
        "ul",
        { className: "checks" },
        check(v.replayOk, `Selection replayed from ORAO: #${v.replayed ?? "—"}`),
        check(v.ownerOk, `Received by your wallet ${short(v.owner)}`),
        // Only what is confirmed: no row waits on the index.
        indexed?.slot
          ? check(true, `Transfer indexed at slot ${indexed.slot.toLocaleString("en-US")}`)
          : "",
      ),

      h(
        "dl",
        { className: "facts" },
        row("Asset", references.address(v.asset)),
        row("Receipt", references.address(v.receipt), ` · queue position ${v.sequence + 1}`),
        row("Randomness", references.address(v.randomness), " (ORAO VRF)"),
        row("Request", v.requestSig ? references.transaction(v.requestSig) : "—"),
        row(
          "Transfer",
          v.settleSig ? references.transaction(v.settleSig) : "settled by another wallet",
        ),
        indexed?.slot && poolNow !== null
          ? row("Pool", v.poolBefore ? `${v.poolBefore} before → ${poolNow} now` : `${poolNow} now`)
          : "",
      ),
    ),
  ]
  const actions = again
    ? h(
        "div",
        {},
        h("button", { type: "button", className: "btn btn-primary", onclick: again }, "Draw again"),
        h("a", { className: "btn btn-secondary", href: "/profile" }, "Your coins"),
      )
    : undefined
  return drawResultFrame(name, v.serial, body, actions)
}

export function openResultSheet(
  { name, title, content, actions }: ResultCard,
  options: { onClose?: () => void; entrance?: "media"; fullHeight?: boolean } = {},
) {
  return openSheet(name, content, { ...options, title, actions })
}
