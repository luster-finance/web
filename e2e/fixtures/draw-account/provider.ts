import { finishLogin, publishProviderSession, session } from "../../../src/privy"
import { connectedWallet } from "../../../src/wallet-access"

export type FixtureAccount = { id: string; address: string }
const accountKey = "privy:draw-account-fixture"
const nextKey = "draw-account-next"

function update() {
  const account = JSON.parse(localStorage.getItem(accountKey) ?? "null") as FixtureAccount | null
  const wallet = account ? connectedWallet(account.address, "Test embedded wallet") : null
  publishProviderSession(
    {
      ready: true,
      authenticated: !!account,
      user: account
        ? { id: account.id, email: `${account.id}@example.test`, method: "email" }
        : null,
      wallets: wallet ? [wallet] : [],
    },
    wallet
      ? [{ address: wallet.address, label: wallet.label, client: "privy", verifiedAt: undefined }]
      : [],
  )
}
export async function start() {
  window.addEventListener("draw-account-test-changed", update)
  update()
}

export function login() {
  window.dispatchEvent(new Event("draw-account-test-login"))
  const next = JSON.parse(sessionStorage.getItem(nextKey) ?? "null") as FixtureAccount | null
  if (!next) return finishLogin("cancelled")
  localStorage.setItem(accountKey, JSON.stringify(next))
  update()
  finishLogin("success", next.id)
}
export async function logout() {
  localStorage.removeItem(accountKey)
}

export async function sign(_bytes: Uint8Array, address: string) {
  window.dispatchEvent(new CustomEvent("draw-account-test-sign", { detail: { address } }))
  throw new Error("User rejected the request.")
}

export const canSign = (address: string) => session().wallet.signer?.address === address
export const connect = async () => {
  throw new Error("No external connector in this fixture.")
}
