// Replaces the wallet provider in this build. It cannot sign or send transactions.
import "./review.css"
import { clusters } from "../../src/clusters"
import { showOperationFailure } from "../../src/operation-notice"
import type { LoginAccount, Session } from "../../src/privy"
import { connectedWallet, noWallet } from "../../src/wallet-access"
import { fixtureWallet } from "./data"

const wallet = {
  ...connectedWallet(fixtureWallet, "Simulated wallet"),
  client: "privy",
}
const secondWallet = { ...wallet, address: "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN" }
const listeners = new Set<(s: Session) => void>()
let current: Session = {
  ready: true,
  authenticated: false,
  wallet: noWallet,
  user: null,
}
let failLogin = false
let failLogout = false
let lateLogin = false
let reviewBalance = 0
export const session = () => current
export const sessionRestorationUnresolved = () => false
function connected(active: boolean, account: typeof wallet | null = wallet) {
  current = {
    ...current,
    ready: true,
    authenticated: active,
    wallet: active
      ? account
        ? { kind: "connected", account, signer: account }
        : { kind: "creating", account: null, signer: null }
      : noWallet,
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
export async function signIn(done?: (account: LoginAccount) => void) {
  if (failLogin) {
    failLogin = false
    showOperationFailure("login", () => void signIn(done))
    return false
  }
  if (lateLogin) {
    lateLogin = false
    setTimeout(() => connected(true), 150)
    done?.({ user: null, address: wallet.address })
    return true
  }
  connected(true)
  done?.({ user: null, address: wallet.address })
  return true
}
export async function signOut() {
  if (failLogout) {
    failLogout = false
    showOperationFailure("logout", () => void signOut())
    return
  }
  connected(false)
}
export async function reconnectWallet(): Promise<"unavailable"> {
  return "unavailable"
}
export async function signTransaction(): Promise<never> {
  throw new Error("Simulated wallet cannot sign transactions.")
}
export function setReviewBalance(value: number) {
  reviewBalance = value
}
export function mountPrivy() {
  // Keep the sheet's RPC context fixed while changing only the fixture worker's reply.
  const rpc = (clusters.devnet.rpc = location.origin + "/api/design-rpc")
  const { fetch } = globalThis
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(input === rpc ? `${rpc}?lamports=${reviewBalance}` : input, init),
    fetch,
  )
  const state = new URLSearchParams(location.search).get("review")
  failLogin = state === "auth-error"
  failLogout = state === "logout-error"
  lateLogin = state === "auth-bridge-late"
  if (state === "result" || state === "pack-rare")
    document.addEventListener("design-review:switch-wallet", () => connected(true, secondWallet), {
      once: true,
    })
  if (state === "funded" || state === "empty")
    document.addEventListener("design-review:sign-out", () => void signOut(), { once: true })
  document.addEventListener(
    "design-review:wallet-changing",
    () => {
      current = { ...current, ready: false, authenticated: false, wallet: noWallet }
      for (const fn of listeners) fn(current)
    },
    { once: true },
  )
  document.addEventListener("design-review:wallet-ready", (event) => {
    current = { ...current, ready: (event as CustomEvent<boolean>).detail }
    for (const fn of listeners) fn(current)
  })
  setReviewBalance(
    ["empty", "deposit", "arrival"].includes(state ?? "")
      ? 0
      : state === "long"
        ? 91502295
        : 420000000,
  )
  if (state === "history") document.querySelector<HTMLInputElement>('input[value="pulls"]')?.click()
  document.getElementById("privy-root")?.setAttribute("data-fixture-provider", "")
  if (state === "auth-loading" || state === "restoring") {
    current = { ...current, ready: false }
    for (const fn of listeners) fn(current)
    if (state === "restoring") setTimeout(() => connected(true), 1800)
  } else if (state === "auth-no-wallet") connected(true, null)
  else connected(state !== "guest" && state !== "auth-out" && !failLogin && !lateLogin)
  void import("./machine").then(({ startReview }) => startReview())
}
