// Replaces the wallet provider in this build. It cannot sign or send transactions.
import "./review.css"
import { clusters } from "../../src/catalog"
import type { Session } from "../../src/privy"
import { fixtureWallet, pool, sample } from "./data"

const wallet = { address: fixtureWallet, label: "Simulated wallet" }
const secondWallet = { ...wallet, address: "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN" }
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
function connected(active: boolean, account = wallet) {
  current = {
    ...current,
    authenticated: active,
    wallet: active ? account : null,
    wallets: active ? [account] : [],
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
  if (state === "result")
    document.addEventListener("design-review:switch-wallet", () => connected(true, secondWallet), {
      once: true,
    })
  setReviewBalance(
    ["empty", "deposit", "arrival"].includes(state ?? "")
      ? 0
      : state === "long"
        ? 91502295
        : 420000000,
  )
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
  note.dataset.fixtureProvider = ""
  note.className = "review-note"
  document.querySelector("#app > main")?.prepend(note)
  connected(state !== "guest")
}
