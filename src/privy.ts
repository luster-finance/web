import { supported, type SigningWallet, type WalletAccount } from "./wallet-ui"
type SessionWallet = { address: string; label: string }
export type Session = {
  ready: boolean
  authenticated: boolean
  user: { id: string | null; email: string | null; method: string | null } | null
  wallet: SessionWallet | null
  wallets: SessionWallet[]
  error: string | null
}
type Actions = {
  login: ReturnType<typeof useLogin>["login"]
  logout: ReturnType<typeof usePrivy>["logout"]
  wallets: ReturnType<typeof useWallets>["wallets"]
  signing: ReturnType<typeof useSignTransaction>
}
import { type PrivyClientConfig, PrivyProvider, useLogin, usePrivy } from "@privy-io/react-auth"
import {
  toSolanaWalletConnectors,
  useSignTransaction,
  useWallets,
} from "@privy-io/react-auth/solana"
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit"
// Privy sign-in for the whole app. React runs only Privy's provider and modal; a bridge component copies
// Privy's state into a small store that the vanilla pages read, and exposes sign-in, sign-out and signing.
import { createElement as e, useEffect } from "react"
import { createRoot } from "react-dom/client"

export const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmxg0cqis00lw0gjtz1oy8b28"
export const CHAIN = "solana:devnet"

const listeners = new Set<(s: Session) => void>()
let state: Session = {
  ready: false,
  authenticated: false,
  user: null,
  wallet: null,
  wallets: [],
  error: null,
}
let actions: Actions | null = null

export const session = () => state
export function onSession(listener: (s: Session) => void) {
  listeners.add(listener)
  listener(state)
  return () => listeners.delete(listener)
}
function publish(next: Partial<Session>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener(state)
}

// ?signer=injected bypasses Privy and signs with the browser's Wallet Standard wallet. It exists for
// automated Devnet runs with a dedicated test key and is labelled as such everywhere it shows.
const injected = new URLSearchParams(location.search).get("signer") === "injected"

export const signIn = () =>
  injected
    ? connectInjected()
    : actions
      ? Promise.resolve(actions.login())
      : Promise.reject(new Error("Sign-in is still loading."))
export const signOut = () => {
  if (!injected) return actions?.logout()
  direct = null // a draw still waiting to sign must not sign with the signed-out account
  publish({ authenticated: false, wallet: null, wallets: [] })
}

// Signs a serialized transaction with the signed-in wallet (embedded or external) and returns the signed bytes.
// `address` is the wallet the caller built the transaction for; signing fails if that is no longer the session's wallet.
export async function signTransaction(bytes: Uint8Array, address: string) {
  if (!state.authenticated || !state.wallet || (address && state.wallet.address !== address))
    throw new Error(
      "You signed out or switched wallets. Sign in with the same wallet to continue this draw.",
    )
  if (injected) {
    if (!direct) throw new Error("Connect the wallet first.")
    const [out] = await direct.wallet.features["solana:signTransaction"].signTransaction({
      account: direct.account,
      chain: CHAIN,
      transaction: bytes,
    })
    return out.signedTransaction
  }
  if (!actions || !state.wallet) throw new Error("Sign in first.")
  const wallet = actions.wallets.find((w) => w.address === address)
  if (!wallet) throw new Error("The signed-in wallet is no longer available. Sign in again.")
  const { signedTransaction } = await actions.signing.signTransaction({
    wallet,
    transaction: bytes,
    chain: CHAIN,
  })
  return signedTransaction
}

function walletLabel(
  wallet: Actions["wallets"][number],
  user: ReturnType<typeof usePrivy>["user"],
) {
  const embedded =
    wallet.standardWallet?.name === "Privy" ||
    user?.linkedAccounts?.some(
      (a) => a.type === "wallet" && a.walletClientType === "privy" && a.address === wallet.address,
    )
  return embedded ? "Privy embedded wallet" : (wallet.standardWallet?.name ?? "External wallet")
}

function Bridge() {
  const { ready, authenticated, user, logout } = usePrivy()
  // Privy reports a cancelled or failed sign-in here (for example an origin not allowed for this app ID).
  const { login } = useLogin({
    onComplete: () => publish({ error: null }),
    onError: (error) => publish({ error: error === "exited_auth_flow" ? null : String(error) }),
  })
  const { wallets, ready: walletsReady } = useWallets()
  const signing = useSignTransaction()
  useEffect(() => {
    actions = { login, logout, wallets, signing }
    const list = authenticated
      ? wallets.map((w) => ({ address: w.address, label: walletLabel(w, user) }))
      : []
    // Prefer the embedded wallet: it exists for every signed-in user and always supports Devnet.
    const wallet = list.find((w) => w.label === "Privy embedded wallet") ?? list[0] ?? null
    publish({
      ready: ready && (!authenticated || walletsReady),
      authenticated,
      wallets: list,
      wallet,
      user: user
        ? {
            id: user.id,
            email: user.email?.address ?? user.google?.email ?? null,
            method: user.linkedAccounts?.[0]?.type ?? null,
          }
        : null,
    })
  }, [ready, authenticated, user, wallets, walletsReady, login, logout, signing])
  return null
}

let direct: { wallet: SigningWallet; account: WalletAccount } | null = null
async function connectInjected() {
  const { getWallets } = await import("@wallet-standard/app")
  const wallet = getWallets()
    .get()
    .find((w): w is SigningWallet => supported(w, CHAIN))
  if (!wallet) throw new Error("No Solana wallet found in this browser.")
  const { accounts } = await wallet.features["standard:connect"].connect()
  const account = accounts.find((a) => a.chains.includes(CHAIN))
  if (!account) throw new Error("No Devnet account was returned.")
  direct = { wallet, account }
  const w = { address: account.address, label: wallet.name + " (direct, not Privy)" }
  publish({
    ready: true,
    authenticated: true,
    wallet: w,
    wallets: [w],
    user: { id: null, email: null, method: "injected" },
  })
}

let mounted = false
export function mountPrivy(rpcUrl = "https://api.devnet.solana.com") {
  if (mounted) return
  mounted = true
  if (injected) return publish({ ready: true })
  const host = document.createElement("div")
  host.id = "privy-root"
  document.body.append(host)
  const wss = rpcUrl.replace(/^http/, "ws")
  try {
    createRoot(host).render(
      e(PrivyProvider, {
        appId: PRIVY_APP_ID,
        config: {
          // Only what the Privy app enables (email and Solana wallets). VITE_PRIVY_LOGIN_METHODS overrides it.
          loginMethods: (import.meta.env.VITE_PRIVY_LOGIN_METHODS || "email,wallet")
            .split(",")
            .map((m: string) => m.trim())
            .filter(Boolean) as PrivyClientConfig["loginMethods"],
          appearance: {
            walletChainType: "solana-only",
            theme: "light",
            accentColor: "#16140F",
            logo: "https://luster.finance/brand/avatar-ink-400.png",
            landingHeader: "Sign in to Luster",
            loginMessage: "Devnet demo. Test tokens only.",
          },
          embeddedWallets: {
            solana: { createOnLogin: "users-without-wallets" },
            ethereum: { createOnLogin: "off" },
          },
          externalWallets: {
            solana: { connectors: toSolanaWalletConnectors({ shouldAutoConnect: false }) },
          },
          solana: {
            rpcs: {
              [CHAIN]: {
                rpc: createSolanaRpc(rpcUrl),
                rpcSubscriptions: createSolanaRpcSubscriptions(wss),
              },
            },
          },
        },
        children: e(Bridge),
      }),
    )
  } catch (error) {
    publish({ error: error instanceof Error ? error.message : String(error) })
  }
}
