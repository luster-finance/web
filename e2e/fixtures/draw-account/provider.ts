import {
  finishLogin,
  publishProviderSession,
  session,
  type SignTransactionUIOptions,
} from "../../../src/privy"
import { connectedWallet } from "../../../src/wallet-access"

export type FixtureAccount =
  | { id: string; address: string | null; external?: boolean }
  | { id: null; address: string; external: true }
const accountKey = "privy:draw-account-fixture"
const nextKey = "draw-account-next"

function update() {
  const account = JSON.parse(localStorage.getItem(accountKey) ?? "null") as FixtureAccount | null
  const wallet = account?.address ? connectedWallet(account.address, "Test wallet") : null
  publishProviderSession(
    {
      ready: !sessionStorage.getItem("draw-account-loading"),
      authenticated: !!account,
      user: account
        ? { id: account.id, email: account.id ? `${account.id}@example.test` : null }
        : null,
      onlyEmbeddedWallets: !!account && !account.external,
      wallets: wallet ? [wallet] : [],
    },
    wallet
      ? [
          {
            address: wallet.address,
            label: wallet.label,
            client: account?.external ? "test_wallet" : "privy",
            verifiedAt: undefined,
          },
        ]
      : [],
  )
}
export async function start(_rpcUrl: string, signal: AbortSignal) {
  if (sessionStorage.getItem("draw-account-delay-sdk")) {
    sessionStorage.removeItem("draw-account-delay-sdk")
    document.documentElement.dataset.drawAccountSdkWaiting = "true"
    await new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    })
  }
  window.addEventListener("draw-account-test-changed", update)
  window.addEventListener("draw-account-test-finish-login", completeLogin)
  window.addEventListener("draw-account-test-cancel-login", () => finishLogin("cancelled"))
  window.addEventListener("draw-account-test-fail-login", () => finishLogin("error"))
  document.documentElement.dataset.drawAccountStarted = "true"
  if (!sessionStorage.getItem("draw-account-delay-session")) update()
}

export function login() {
  window.dispatchEvent(new Event("draw-account-test-login"))
  if (!sessionStorage.getItem("draw-account-delay-login")) completeLogin()
}

function completeLogin() {
  const next = JSON.parse(sessionStorage.getItem(nextKey) ?? "null") as FixtureAccount | null
  if (!next) return finishLogin("cancelled")
  localStorage.setItem(accountKey, JSON.stringify(next))
  update()
  const authenticatedAddress = sessionStorage.getItem("draw-account-authenticated-address")
  finishLogin(
    "success",
    next.id ?? undefined,
    authenticatedAddress === null ? next.address : null,
    authenticatedAddress === "" ? null : (authenticatedAddress ?? undefined),
    "email",
  )
  const replacement = sessionStorage.getItem("draw-account-replacement")
  if (replacement) {
    localStorage.setItem(accountKey, replacement)
    update()
  }
}
export async function logout() {
  localStorage.removeItem(accountKey)
}

export async function sign(
  _bytes: Uint8Array,
  address: string,
  _external: boolean,
  uiOptions?: SignTransactionUIOptions,
) {
  document.documentElement.dataset.drawConfirmation = uiOptions ? "hidden" : "shown"
  window.dispatchEvent(new CustomEvent("draw-account-test-sign", { detail: { address } }))
  throw new Error("User rejected the request.")
}

export const canSign = (address: string) => session().wallet.signer?.address === address
export const connect = async () => {
  throw new Error("No external connector in this fixture.")
}
