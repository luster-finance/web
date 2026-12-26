// Views shared by Market and Profile. Everything shown comes from the index: on-chain state plus the
// metadata JSON the asset URI points at. Missing data is said to be missing, never filled in.
import { explorer, ext, h, short } from "../ui.ts"
import type { Asset } from "./types"

export const tierLabel = (id: string, name: string) =>
  h("span", { className: "tier-label", dataset: { tier: id } }, name)

export function holder(item: Asset, me?: string | null) {
  if (!item.minted) return { text: "Not minted", tone: "warn" }
  if (item.inEscrow) return { text: "In the pool", tone: "ok" }
  if (me && item.owner === me) return { text: "Yours", tone: "mine" }
  // The index knows the current holder, not who drew the coin: it may have been transferred since.
  return { text: "Held by " + short(item.owner), tone: "" }
}

export const addressLink = (address: string) => ext(explorer("address", address), short(address))
export const txLink = (sig: string, label?: string) => ext(explorer("tx", sig), label ?? short(sig))

export function errorBox(retry: () => void, notFound = false) {
  return h(
    "div",
    { className: "notice error", role: "alert" },
    h(
      "p",
      { className: notFound ? undefined : "index-unreachable" },
      notFound ? "Coin not found" : "Couldn't load this data. Check your connection and try again.",
    ),
    h(
      "button",
      { type: "button", className: "btn btn-secondary small", onclick: retry },
      "Try again",
    ),
  )
}
