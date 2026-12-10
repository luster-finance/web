// Views shared by Market and Profile. Everything shown comes from the index: on-chain state plus the
// metadata JSON the asset URI points at. Missing data is said to be missing, never filled in.
import { explorer, ext, h, short } from "../ui.ts"
import { freshness } from "./api"
import type { Asset, Metadata, IndexStatus } from "./types"

// Age the server snapshot while it is visible. Replacing/removing the element stops its clock.
export function indexTime(index: IndexStatus) {
  const time = h("time", {})
  const receivedAt = Date.now()
  const update = () => {
    const ageMs = index.ageMs == null ? null : index.ageMs + Math.max(0, Date.now() - receivedAt)
    const state = freshness({ ...index, ageMs })
    time.className = "fresh " + state.tone
    time.replaceChildren(h("span", { title: state.text }, state.label))
    if (index.indexedAt) {
      time.dateTime = new Date(index.indexedAt).toISOString()
      setTimeout(
        () => {
          if (time.isConnected) update()
        },
        (ageMs ?? 0) < 60_000 ? 1000 : 30_000,
      )
    }
  }
  update()
  return time
}

export const tierLabel = (id: string, name: string) =>
  h("span", { className: "tier-label", dataset: { tier: id } }, name)

export const trait = (metadata: Metadata | null | undefined, name: string) => {
  const v = metadata?.attributes?.find((a) => a.trait_type === name)?.value
  return v == null ? undefined : String(v)
}

export function holder(item: Asset, me?: string | null) {
  if (item.indexed === false) return { text: "Ownership unavailable", tone: "pending" }
  if (!item.minted) return { text: "Not minted", tone: "warn" }
  if (item.inEscrow) return { text: "In the pool", tone: "ok" }
  if (me && item.owner === me) return { text: "Yours", tone: "mine" }
  // The index knows the current holder, not who drew the coin: it may have been transferred since.
  return { text: "Held by " + short(item.owner), tone: "" }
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
          { type: "button", className: "btn btn-secondary small", onclick: retry },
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
