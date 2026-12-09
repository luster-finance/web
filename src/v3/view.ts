import { prizeOf, yen } from "../gacha/prizes.ts"
// Views shared by the Edition V3 pages. Everything shown comes from the index: on-chain state plus the
// metadata JSON the asset URI points at. Missing data is said to be missing, never filled in.
import { designs, imageUrl } from "../inventory/v3"
import { ago, explorer, ext, h, number, pad2, short } from "../ui.ts"
import { freshness } from "./api.ts"
import type { Asset, Metadata, IndexStatus, Counts } from "./types"

export const tierLabel = (id: string, name: string) =>
  h("span", { className: "tier-label", dataset: { tier: id } }, name)

export const trait = (metadata: Metadata | null | undefined, name: string) => {
  const v = metadata?.attributes?.find((a) => a.trait_type === name)?.value
  return v == null ? undefined : String(v)
}

export function holder(item: Asset, me?: string | null) {
  if (!item.minted) return { text: "Not minted", tone: "warn" }
  if (item.inEscrow) return { text: "In escrow · available", tone: "ok" }
  if (me && item.owner === me) return { text: "Owned by you", tone: "mine" }
  return { text: "Drawn · held by " + short(item.owner), tone: "" }
}

export function coinImage(item: Asset, size = "card") {
  const src = item.metadata?.image
  if (!src)
    return h(
      "div",
      { className: "coin-img missing " + size, role: "img", ariaLabel: "Image not loaded yet" },
      h("span", {}, item.metadataError ? "Metadata unavailable" : "Metadata loading"),
    )
  const design = designs.find((d) => imageUrl(d.image) === src)
  return h(
    "div",
    { className: "coin-img " + size },
    h("img", {
      src,
      srcset: design ? `/images/coins/${design.id}-320.webp 320w, ${src} 600w` : undefined,
      sizes: size === "large" ? "(max-width: 760px) 90vw, 480px" : "(max-width: 760px) 42vw, 240px",
      alt: `${item.metadata?.name}, illustrative photo of a fictional coin`,
      loading: "lazy",
      width: 320,
      height: 320,
    }),
  )
}

export function coinCard(item: Asset, me?: string | null) {
  const state = holder(item, me)
  const prize = prizeOf(item.serial)
  const name = item.metadata?.name ?? item.name ?? `Serial ${pad2(item.serial)}`
  return h(
    "a",
    { className: "coin-card", href: `/coins/${pad2(item.serial)}` },
    coinImage(item),
    h(
      "div",
      { className: "coin-meta" },
      h(
        "p",
        { className: "label-md" },
        `#${pad2(item.serial)} · ${[trait(item.metadata, "Metal"), trait(item.metadata, "Denomination")].filter(Boolean).join(" ") || "Metadata pending"}`,
      ),
      h("h3", {}, name),
      h(
        "p",
        { className: "card-tier" },
        tierLabel(prize.tier, prize.tierName),
        ` · ${yen(prize.valueJpy)} demo value`,
      ),
      h("p", { className: "chip-status " + state.tone }, state.text),
    ),
  )
}

export function freshnessBar(index: IndexStatus, onRefresh?: () => void) {
  const f = freshness(index)
  return h(
    "p",
    { className: "freshness " + f.tone, role: "status" },
    h("span", { className: "pulse", ariaHidden: "true" }),
    f.text,
    onRefresh
      ? h("button", { type: "button", className: "link-button", onclick: onRefresh }, "Refresh")
      : "",
  )
}

export function countsRow(counts: Counts, pool: IndexStatus["pool"]) {
  const cell = (label: string, value: string, note: string) =>
    h(
      "div",
      { className: "stat" },
      h("p", { className: "label-md" }, label),
      h("p", { className: "stat-value" }, value),
      note ? h("p", { className: "stat-note" }, note) : "",
    )
  return h(
    "div",
    { className: "stats" },
    cell("IN ESCROW", number(counts.inEscrow), `of ${counts.size} pre-minted`),
    cell("DRAWN", number(counts.claimed), "transferred to winners"),
    cell("IN QUEUE", pool ? number(pool.pending) : "—", "waiting for randomness"),
    cell("MINTED", `${number(counts.minted)}/${counts.size}`, "Metaplex Core assets"),
  )
}

export const addressLink = (address: string, label?: string) =>
  ext(explorer("address", address), label ?? short(address))
export const txLink = (sig: string, label?: string) => ext(explorer("tx", sig), label ?? short(sig))

export function errorBox(error: unknown, retry?: () => void) {
  return h(
    "div",
    { className: "notice error", role: "alert" },
    h("p", {}, error instanceof Error ? error.message : String(error)),
    retry
      ? h(
          "button",
          { type: "button", className: "btn-secondary small", onclick: retry },
          "Try again",
        )
      : "",
  )
}

export const loading = (text: string) =>
  h(
    "p",
    { className: "loading", role: "status" },
    h("span", { className: "spinner", ariaHidden: "true" }),
    text,
  )
export { ago }
