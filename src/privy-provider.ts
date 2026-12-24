import {
  type PrivyClientConfig,
  PrivyProvider,
  useConnectWallet,
  useLogin,
  useModalStatus,
  usePrivy,
} from "@privy-io/react-auth"
import {
  toSolanaWalletConnectors,
  useSignTransaction,
  useWallets,
} from "@privy-io/react-auth/solana"
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit"
import { getWallets } from "@wallet-standard/app"
// Privy sign-in for the whole app. React runs only Privy's provider and modal; a bridge component copies
// Privy's state into a small store that the vanilla pages read, and exposes sign-in, sign-out and signing.
import { createElement as e, useEffect } from "react"
import { createRoot } from "react-dom/client"

import { CHAIN, finishLogin, isWalletCancellation, publishProviderSession } from "./privy"
import { confirmedLoginWallet, connectedWallet, type LinkedWallet } from "./wallet-access"

type Actions = {
  login: ReturnType<typeof useLogin>["login"]
  logout: ReturnType<typeof usePrivy>["logout"]
  wallets: ReturnType<typeof useWallets>["wallets"]
  signing: ReturnType<typeof useSignTransaction>
  connectWallet: ReturnType<typeof useConnectWallet>["connectWallet"]
}
const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmxg0cqis00lw0gjtz1oy8b28"
let actions: Actions | null = null
let resolveReady: (() => void) | undefined
let modalConnection: PromiseWithResolvers<string> | undefined
let connectModalOpen = false

function linkedWallets(user: ReturnType<typeof usePrivy>["user"]): LinkedWallet[] {
  return (
    user?.linkedAccounts.flatMap((account) =>
      account.type === "wallet" && account.chainType === "solana"
        ? [
            {
              address: account.address,
              client: account.walletClientType,
              verifiedAt: account.latestVerifiedAt?.getTime(),
              index: account.walletIndex ?? undefined,
              label:
                account.walletClientType === "privy" ? "Privy embedded wallet" : "External wallet",
            },
          ]
        : [],
    ) ?? []
  )
}

function Bridge() {
  const { ready, authenticated, user, logout } = usePrivy()
  const { wallets, ready: walletsReady } = useWallets()
  const { isOpen } = useModalStatus()
  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => modalConnection?.resolve(wallet.address),
    onError(error) {
      // Privy also reports this code when its connect-only modal is closed.
      if (error !== "generic_connect_wallet_error") modalConnection?.reject(error)
    },
  })
  useEffect(() => {
    connectModalOpen = isOpen
    if (isOpen || !modalConnection) return
    modalConnection.reject(new Error("User cancelled the connection."))
    modalConnection = undefined
  }, [isOpen])
  // Privy reports a cancelled or failed sign-in here (for example an origin not allowed for this app ID).
  const { login } = useLogin({
    onComplete: ({ user, wasAlreadyAuthenticated, loginMethod, loginAccount }) => {
      let address: string | null | undefined
      if (!wasAlreadyAuthenticated && loginMethod === "siws")
        address =
          loginAccount?.type === "wallet" && loginAccount.chainType === "solana"
            ? confirmedLoginWallet(
                linkedWallets(user),
                getWallets()
                  .get()
                  .flatMap((wallet) => wallet.accounts),
                loginAccount.address,
              )
            : null
      finishLogin(wasAlreadyAuthenticated ? "existing" : "success", user.id, address)
    },
    onError: (error) => {
      const visible = !!document.getElementById("privy-modal-content")?.getClientRects().length
      finishLogin(isWalletCancellation(error) ? "cancelled" : visible ? "handled" : "error")
    },
  })
  const signing = useSignTransaction()
  useEffect(() => {
    actions = { login, logout, wallets, signing, connectWallet }
    if (ready) resolveReady?.()
    const linked = linkedWallets(user)
    publishProviderSession(
      {
        ready:
          ready &&
          (!authenticated ||
            (!!user && (walletsReady || linked.some((w) => w.client !== "privy")))),
        authenticated,
        wallets: wallets.map((wallet) =>
          connectedWallet(wallet.address, wallet.standardWallet.name),
        ),
        user:
          authenticated && user
            ? {
                id: user.id,
                email: user.email?.address ?? user.google?.email ?? null,
                method: user.linkedAccounts?.[0]?.type ?? null,
              }
            : null,
      },
      linked,
    )
  }, [ready, authenticated, user, wallets, walletsReady, login, logout, signing, connectWallet])
  return null
}

function mount(rpcUrl: string) {
  const host = document.getElementById("privy-root")
  if (!host) throw new Error("The shared layout is missing its Privy host.")
  const wss = rpcUrl.replace(/^http/, "ws")
  const root = createRoot(host)
  root.render(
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
  return root
}

export function start(rpcUrl: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const root = mount(rpcUrl)
    const abort = () => {
      root.unmount()
      actions = null
      resolveReady = undefined
      reject(signal.reason)
    }
    signal.addEventListener("abort", abort, { once: true })
    resolveReady = () => {
      signal.removeEventListener("abort", abort)
      resolveReady = undefined
      resolve()
    }
  })
}
export function login() {
  return actions?.login()
}
export function logout() {
  return actions?.logout()
}

function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

export async function connect(client: string | undefined, signal: AbortSignal) {
  if (!actions) throw new Error("Sign in first.")
  signal.throwIfAborted()
  const direct = getWallets()
    .get()
    .find((wallet) => wallet.name.toLowerCase().split(" ").join("_") === client)
  const feature = direct?.features["standard:connect"] as
    | { connect?: () => Promise<{ accounts: readonly { address: string }[] }> }
    | undefined
  if (feature && typeof feature.connect === "function") {
    const { accounts } = await untilAborted(signal, feature.connect())
    const account = accounts[0]
    if (!account) throw new Error("The wallet returned no account.")
    return account.address
  }
  // Leave ownership with Privy until the modal closes, including when our wait expires.
  if (modalConnection) throw new Error("A wallet connection window is already open.")
  const attempt = (modalConnection = Promise.withResolvers<string>())
  try {
    actions.connectWallet({ walletChainType: "solana-only" })
    return await untilAborted(signal, attempt.promise)
  } finally {
    if (modalConnection === attempt && !connectModalOpen) modalConnection = undefined
  }
}

function signer(address: string) {
  return actions?.wallets.find(
    (w) => w.address === address && w.standardWallet.accounts.some((a) => a.address === address),
  )
}

export const canSign = (address: string) => !!signer(address)

export async function sign(bytes: Uint8Array, address: string) {
  const wallet = signer(address)
  if (!actions || !wallet) throw new Error("The signed-in wallet is no longer available.")
  const { signedTransaction } = await actions.signing.signTransaction({
    wallet,
    transaction: bytes,
    chain: CHAIN,
  })
  return signedTransaction
}
