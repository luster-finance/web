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
type Fixture = { linked: FixtureWallet[]; email?: string }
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
    id: "wallet-reload-user",
    email: fixture.email ? { address: fixture.email } : undefined,
    linkedAccounts: fixture.linked.map((wallet) => ({
      ...wallet,
      latestVerifiedAt: new Date(wallet.latestVerifiedAt),
    })),
  }
}
let user = read()
let modal: {
  onSuccess: (value: { wallet: { address: string } }) => void
  onError: (error: string) => void
} | null = null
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

async function chooseWallet(current: NonNullable<typeof modal>) {
  try {
    const account = await connect()
    if (!account) throw new Error("Wallet missing")
    current.onSuccess({ wallet: account })
  } catch {
    current.onError("unknown_connect_wallet_error")
  } finally {
    modal = null
    update()
  }
}

export function PrivyProvider({ children }: { children: ReactNode }) {
  const current = useSyncExternalStore(subscribe, () => modal)
  return createElement(
    "div",
    null,
    children,
    current &&
      createElement(
        "button",
        {
          type: "button",
          onClick: () => chooseWallet(current),
        },
        "Connect test wallet",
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
export function useConnectWallet(callbacks: NonNullable<typeof modal>) {
  return {
    connectWallet() {
      modal = callbacks
      update()
    },
  }
}
export function useModalStatus() {
  return { isOpen: useSyncExternalStore(subscribe, () => !!modal) }
}
