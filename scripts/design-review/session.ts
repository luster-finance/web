// Replaces the wallet provider in this build. It cannot sign or send transactions.
import "./review.css"
import { clusters } from "../../src/catalog"
import type { Session } from "../../src/privy"
import { fixtureWallet, pool, sample } from "./data"

const wallet = { address: fixtureWallet, label: "Simulated wallet" }
const listeners = new Set<(s: Session) => void>()
let current: Session = {
  ready: true,
  authenticated: false,
  wallet: null,
  wallets: [],
  user: null,
  error: null,
}
export const session = () => current
function connected(active: boolean) {
  current = {
    ...current,
    authenticated: active,
    wallet: active ? wallet : null,
    wallets: active ? [wallet] : [],
  }
  for (const fn of listeners) fn(current)
}
export function onSession(fn: (s: Session) => void) {
  listeners.add(fn)
  fn(current)
  return () => {
    listeners.delete(fn)
  }
}
export async function signIn(done?: () => void) {
  connected(true)
  done?.()
}
export async function signOut() {
  connected(false)
}
export async function signTransaction(): Promise<never> {
  throw new Error("Simulated wallet cannot sign transactions.")
}
export function setReviewBalance(value: number) {
  clusters.devnet.rpc = location.origin + "/api/design-rpc?lamports=" + value
}
export function mountPrivy() {
  const state = new URLSearchParams(location.search).get("review")
  setReviewBalance(
    ["empty", "deposit", "arrival"].includes(state ?? "")
      ? 0
      : state === "long"
        ? 91502295
        : 420000000,
  )
  localStorage.setItem("luster-gacha-guide-v1", "seen")
  if (state === "history") {
    const key = ["luster-v3", pool, fixtureWallet].join(":")
    if (!localStorage.getItem(key))
      localStorage.setItem(
        key,
        JSON.stringify({
          draws: [{ ...sample, at: Date.now(), indexedSlot: sample.indexed.slot }],
        }),
      )
    document.querySelector<HTMLInputElement>('input[value="pulls"]')?.click()
  }
  const note = document.createElement("a")
  note.href = "/design-review"
  note.textContent = "Design review · Simulated · 状態一覧"
  note.className = "review-note"
  document.querySelector("main")?.prepend(note)
  connected(state !== "guest")
}
