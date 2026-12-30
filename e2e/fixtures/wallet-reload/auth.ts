import { getWallets } from "@wallet-standard/app"
import { createElement, useSyncExternalStore, type ReactNode } from "react"

export type FixtureWallet = {
  address: string
  chainType: "solana"
  latestVerifiedAt: string
  type: "wallet"
  walletClientType: string
}
type User = {
  id: string
  email?: { address: string }
  linkedAccounts: (Omit<FixtureWallet, "latestVerifiedAt"> & { latestVerifiedAt: Date })[]
}
type Fixture = { linked: FixtureWallet[]; email?: string; id?: string }
const sessionKey = "privy:wallet-reload-fixture"
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const update = () => listeners.forEach((listener) => listener())
const read = (): User | null => {
  const raw = localStorage.getItem(sessionKey)
  if (!raw) return null
  const fixture: Fixture = JSON.parse(raw)
  return {
    id: fixture.id ?? "wallet-reload-user",
    email: fixture.email ? { address: fixture.email } : undefined,
    linkedAccounts: fixture.linked.map((wallet) => ({
      ...wallet,
      latestVerifiedAt: new Date(wallet.latestVerifiedAt),
    })),
  }
}
let user = read()
window.addEventListener("wallet-test-reconnect", async () => {
  const { reconnectWallet } = await import("../../../src/privy")
  const result = await reconnectWallet(new AbortController().signal)
  document.documentElement.dataset.walletTestReconnect = result
})
type ConnectCallbacks = {
  onSuccess: (value: { wallet: { address: string } }) => void
  onError: (error: string) => void
}
type ConnectModal = ConnectCallbacks & { failed?: boolean }
let modal: ConnectModal | null = null
const defaultWallet = () =>
  getWallets()
    .get()
    .find((wallet) => wallet.name === "Reload test wallet")
const connect = async () => {
  const feature = defaultWallet()?.features["standard:connect"] as
    | { connect(): Promise<{ accounts: readonly { address: string }[] }> }
    | undefined
  return (await feature?.connect())?.accounts[0]
}

async function chooseWallet(current: ConnectModal) {
  try {
    const account = await connect()
    if (!account) throw new Error("Wallet missing")
    current.onSuccess({ wallet: account })
    closeWalletModal(current)
  } catch {
    current.onError("user_rejected_request")
    if (modal === current) {
      modal = { ...current, failed: true }
      update()
    }
  }
}

function closeWalletModal(current: ConnectModal) {
  if (modal !== current) return
  modal = null
  update()
}

export function PrivyProvider({ children }: { children: ReactNode }) {
  const current = useSyncExternalStore(subscribe, () => modal)
  return createElement(
    "div",
    null,
    children,
    current &&
      createElement(
        "div",
        {
          role: "dialog",
          "aria-label": "Test wallet connection",
          // Privy renders the wallet picker in an overlay above the page.
          style: {
            position: "fixed",
            inset: 0,
            zIndex: 999999,
            display: "grid",
            placeContent: "center",
          },
        },
        current.failed && createElement("p", { role: "alert" }, "Test wallet connection refused"),
        createElement(
          "button",
          { type: "button", onClick: () => chooseWallet(current) },
          current.failed ? "Retry test wallet" : "Connect test wallet",
        ),
        createElement(
          "button",
          { type: "button", onClick: () => closeWalletModal(current) },
          "Close test wallet",
        ),
      ),
  )
}
export function usePrivy() {
  const current = useSyncExternalStore(subscribe, () => user)
  return {
    ready: true,
    authenticated: !!current,
    user: current,
    async logout() {
      if (sessionStorage.getItem("wallet-test-logout") === "hold") {
        const complete = new Promise<void>((resolve) =>
          window.addEventListener("wallet-test-complete-logout", () => resolve(), { once: true }),
        )
        document.documentElement.dataset.walletTestLogout = "waiting"
        await complete
      }
      localStorage.removeItem(sessionKey)
      user = null
      update()
    },
  }
}

export function useLogin(callbacks: {
  onComplete: (value: {
    user: User
    wasAlreadyAuthenticated: boolean
    loginMethod: "siws" | "email"
    loginAccount: User["linkedAccounts"][number] | undefined
  }) => void
}) {
  return {
    async login() {
      window.dispatchEvent(new Event("wallet-test-login"))
      const fixture: Fixture = JSON.parse(sessionStorage.getItem("wallet-reload-test")!)
      const account = fixture.email ? undefined : await connect()
      localStorage.setItem(sessionKey, JSON.stringify(fixture))
      user = read()!
      callbacks.onComplete({
        user,
        wasAlreadyAuthenticated: false,
        loginMethod: fixture.email ? "email" : "siws",
        loginAccount: user.linkedAccounts.find((wallet) => wallet.address === account?.address),
      })
      update()
    },
  }
}
export function useConnectWallet(callbacks: ConnectCallbacks) {
  return {
    connectWallet() {
      if (sessionStorage.getItem("wallet-test-modal") === "never") {
        document.documentElement.dataset.walletTestModal = "blocked"
        return
      }
      modal = { ...callbacks }
      update()
    },
  }
}
const siws = {
  generateSiwsMessage: () => Promise.reject(new Error("Not part of this fixture")),
  loginWithSiws: () => Promise.reject(new Error("Not part of this fixture")),
}
export const useLoginWithSiws = () => siws
export function useModalStatus() {
  return { isOpen: useSyncExternalStore(subscribe, () => !!modal) }
}
