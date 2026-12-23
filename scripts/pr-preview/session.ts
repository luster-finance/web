// Replaces the wallet provider in pull request previews. Nothing here can sign in or sign.
import { clusters } from "../../src/clusters"
import type { Session } from "../../src/privy"
import { fixtureWallet } from "../design-review/data"
import { balances, isBalance } from "./purchase-scenarios"

const anonymous: Session = {
  ready: true,
  authenticated: false,
  user: null,
  wallet: null,
  wallets: [],
}
const wallet = { address: fixtureWallet, label: "Simulated wallet" }
/** The purchase screens belong to a buyer. Every other preview page shows what a visitor sees. */
const current = (): Session => {
  const query = new URLSearchParams(location.search)
  return query.has("purchase") || query.has("check")
    ? { ...anonymous, authenticated: true, wallet, wallets: [wallet] }
    : anonymous
}

export const session = current
export function onSession(listener: (value: Session) => void) {
  listener(current())
  return () => {}
}
export function mountPrivy() {
  const chosen = new URLSearchParams(location.search).get("balance")
  const { lamports } = balances[isBalance(chosen) ? chosen : "enough"]
  clusters.devnet.rpc = `${location.origin}/api/design-rpc?lamports=${lamports ?? "unreadable"}`
}
export async function signIn() {
  throw new Error("Sign-in is disabled in PR previews.")
}
export async function signOut() {}
export async function signTransaction() {
  throw new Error("Signing is disabled in PR previews.")
}
