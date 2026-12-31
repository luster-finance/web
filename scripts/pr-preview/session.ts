// Replaces the wallet provider in pull request previews. Nothing here can sign in or sign.
import { clusters } from "../../src/clusters"
import type { Session } from "../../src/privy"
import {
  connectedWallet,
  noWallet,
  type WalletAccess,
  type WalletConnection,
} from "../../src/wallet-access"
import { firstTimeWallet, fixtureWallet } from "../design-review/data"
import { balances, isBalance, isDrawProof } from "./purchase-scenarios"

const anonymous: Session = {
  ready: true,
  authenticated: false,
  user: null,
  wallet: noWallet,
}
const buyer = { id: "preview-buyer", email: null }
const wallet = connectedWallet(fixtureWallet, "Simulated wallet")
const disconnected: WalletAccess = { kind: "disconnected", account: wallet, signer: null }
const connected: WalletAccess = { kind: "connected", account: wallet, signer: wallet }
const unselected: WalletAccess = { kind: "unselected", account: null, signer: null }
const listeners = new Set<(session: Session) => void>()
let scenario: string | null
let fixture: WalletAccess | undefined

function publish(access: WalletAccess) {
  fixture = access
  for (const listener of listeners) listener(current())
}

const current = (): Session => {
  if (fixture) return { ...anonymous, authenticated: true, user: buyer, wallet: fixture }
  const query = new URLSearchParams(location.search)
  const selected = query.get("wallet")
  const namedWallet =
    selected === "phantom" || selected === "solflare"
      ? { ...wallet, label: selected === "phantom" ? "Phantom" : "Solflare", client: selected }
      : null
  return query.has("purchase") || query.has("check") || isDrawProof(query.get("draw-proof"))
    ? {
        ...anonymous,
        authenticated: true,
        user: buyer,
        wallet: namedWallet
          ? { kind: "connected", account: namedWallet, signer: namedWallet }
          : ["email", "google"].includes(query.get("login") ?? "") && selected !== "external"
            ? { ...connected, account: { ...wallet, client: "privy" } }
            : connected,
      }
    : anonymous
}

export const session = current
export const sessionRestorationUnresolved = () => false
export function onSession(listener: (value: Session) => void) {
  listeners.add(listener)
  listener(current())
  return () => listeners.delete(listener)
}
export function mountPrivy() {
  const query = new URLSearchParams(location.search)
  const chosen = query.get("balance")
  const { lamports } = balances[isBalance(chosen) ? chosen : "enough"]
  const rpc = new URL("/api/design-rpc", location.origin)
  rpc.searchParams.set("lamports", String(lamports ?? "unreadable"))
  const fee = query.get("fee")
  if (fee === "loading" || fee === "unavailable") rpc.searchParams.set("fee", fee)
  // The page keeps an answer per address for a minute. A reload has to wait for its own.
  if (fee === "pending") rpc.searchParams.set("visit", String(Date.now()))
  clusters.devnet.rpc = rpc.href
  scenario = query.get("wallet-reload")
  if (scenario === "unselected") publish(unselected)
  else if (scenario === "creating") publish({ kind: "creating", account: null, signer: null })
  else if (["ready", "slow", "unavailable", "different", "cancelled"].includes(scenario ?? ""))
    publish(disconnected)
  // The wallet stays signed in at Gacha, where the link to the pack leads without these parameters.
  if (query.get("pack") === "unopened") {
    const buyer = connectedWallet(
      query.get("coins") === "none" ? firstTimeWallet : fixtureWallet,
      wallet.label,
    )
    publish({ kind: "connected", account: buyer, signer: buyer })
  }
}
export async function signIn() {
  throw new Error("Sign-in is disabled in PR previews.")
}
export async function signOut() {}
export async function reconnectWallet(signal: AbortSignal): Promise<WalletConnection> {
  if (signal.aborted) return "cancelled"
  const before = fixture
  if (!before || before.kind === "connecting") return "unavailable"
  publish({ kind: "connecting", account: before.account, signer: null })
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, scenario === "slow" ? 13_000 : 700)
    signal.addEventListener("abort", finish, { once: true })
    if (signal.aborted) finish()
  })
  if (signal.aborted) {
    publish(before)
    return "cancelled"
  }
  if (scenario === "ready" || scenario === "slow" || scenario === "unselected") {
    publish(connected)
    return "connected"
  }
  publish(before)
  if (scenario === "cancelled") return "cancelled"
  return scenario === "different" ? "mismatch" : "unavailable"
}
export async function signTransaction() {
  throw new Error("Signing is disabled in PR previews.")
}
