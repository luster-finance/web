import { CHAIN, finishLogin, publish, publishProviderSession, session } from "./privy"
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

const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmxg0cqis00lw0gjtz1oy8b28"
let actions: Actions | null = null
let resolveReady: (() => void) | undefined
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
    onComplete: ({ wasAlreadyAuthenticated }) => {
      finishLogin(!wasAlreadyAuthenticated, true)
      publish({ error: null })
    },
    onError: (error) => {
      finishLogin(false)
      publish({ error: error === "exited_auth_flow" ? null : String(error) })
    },
  })
  const { wallets, ready: walletsReady } = useWallets()
  const signing = useSignTransaction()
  useEffect(() => {
    actions = { login, logout, wallets, signing }
    if (ready) resolveReady?.()
    const previous = session()
    const restoringWallets = authenticated && !walletsReady && previous.user?.id === user?.id
    const list =
      restoringWallets && previous.wallet
        ? previous.wallets
        : authenticated
          ? wallets.map((w) => ({ address: w.address, label: walletLabel(w, user) }))
          : []
    // Prefer the embedded wallet: it exists for every signed-in user and always supports Devnet.
    const wallet = list.find((w) => w.label === "Privy embedded wallet") ?? list[0] ?? null
    publishProviderSession({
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

function mount(rpcUrl: string) {
  const host = document.createElement("div")
  host.id = "privy-root"
  document.body.append(host)
  const wss = rpcUrl.replace(/^http/, "ws")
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
}

export function start(rpcUrl: string) {
  return new Promise<void>((resolve) => {
    resolveReady = resolve
    mount(rpcUrl)
  })
}
export function login() {
  return actions?.login()
}
export function logout() {
  return actions?.logout()
}
export async function sign(bytes: Uint8Array, address: string) {
  if (!actions) throw new Error("Sign in first.")
  const wallet = actions.wallets.find((w) => w.address === address)
  if (!wallet) throw new Error("The signed-in wallet is no longer available. Sign in again.")
  const { signedTransaction } = await actions.signing.signTransaction({
    wallet,
    transaction: bytes,
    chain: CHAIN,
  })
  return signedTransaction
}
