import {
  PrivyProvider,
  useConnectWallet,
  useLogin,
  useLoginWithSiws,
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
import type { Wallet } from "@wallet-standard/base"
// Privy sign-in for the whole app. React runs only Privy's provider and modal; a bridge component copies
// Privy's state into a small store that the vanilla pages read, and exposes sign-in, sign-out and signing.
import { createElement as e, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"

import { registerReconnectingPhantom } from "./phantom-wallet"
import {
  CHAIN,
  finishLogin,
  isWalletCancellation,
  publishProviderSession,
  purchaseOpen,
} from "./privy"
import {
  confirmedLoginWallet,
  connectedWallet,
  isEmbeddedClient,
  walletAccess,
  type LinkedWallet,
  type WalletSignature,
} from "./wallet-access"

type Actions = {
  login: ReturnType<typeof useLogin>["login"]
  logout: ReturnType<typeof usePrivy>["logout"]
  wallets: ReturnType<typeof useWallets>["wallets"]
  signing: ReturnType<typeof useSignTransaction>
  siws: Pick<ReturnType<typeof useLoginWithSiws>, "generateSiwsMessage" | "loginWithSiws">
  connectWallet: ReturnType<typeof useConnectWallet>["connectWallet"]
}
// The Privy SDK reads the registry when it mounts.
registerReconnectingPhantom({ attempt: () => modalTurn, onDevnet: signInOnDevnet })
const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || "cmxg0cqis00lw0gjtz1oy8b28"
let actions: Actions | null = null
let resolveReady: (() => void) | undefined
let modalConnection:
  | { answer: PromiseWithResolvers<string>; opening: ReturnType<typeof setTimeout> | undefined }
  | undefined
let connectModalOpen = false
let modalTurn = 0
let render: (() => void) | undefined
let starts = 0
// Pending while a provider that was started again reads the saved session.
let restarting: PromiseWithResolvers<void> | undefined
let leaving: Promise<void> | undefined
// A sign-in with a Devnet message, until the provider that starts again for it has its wallet.
let devnetLogin: { address: string; attempt: number; restarted: boolean } | undefined
const EXTENSION_APPROVAL_MS = 60_000
const MODAL_OPEN_MS = 10_000
const RESTART_MS = 10_000
const PURCHASE_POLL_MS = 1_000
const RESTORED_WALLET_MS = 2_000

function updateConnectModal(open: boolean) {
  if (open) clearTimeout(modalConnection?.opening)
  else if (connectModalOpen)
    modalConnection?.answer.reject(new Error("User cancelled the connection."))
  if (open !== connectModalOpen) modalTurn++
  connectModalOpen = open
}

function supportsSigning(wallet: Wallet) {
  const feature = wallet.features["solana:signTransaction"] as
    | { signTransaction?: unknown }
    | undefined
  return typeof feature?.signTransaction === "function"
}

function signingAccount(wallet: Actions["wallets"][number]) {
  return (
    supportsSigning(wallet.standardWallet) &&
    wallet.standardWallet.accounts.some((account) => account.address === wallet.address)
  )
}

const walletClientName = (name: string) => name.toLowerCase().replaceAll(" ", "_")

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
              label: isEmbeddedClient(account.walletClientType)
                ? "Privy embedded wallet"
                : "External wallet",
            },
          ]
        : [],
    ) ?? []
  )
}

const loginWallet = (linked: LinkedWallet[], address: string) =>
  confirmedLoginWallet(
    linked,
    getWallets()
      .get()
      .flatMap((wallet) => wallet.accounts),
    address,
  )

function Bridge({ start }: { start: number }) {
  const { ready, authenticated, user, logout } = usePrivy()
  const { wallets, ready: walletsReady } = useWallets()
  const { isOpen } = useModalStatus()
  const { connectWallet } = useConnectWallet({
    onSuccess({ wallet }) {
      if (connectModalOpen) modalConnection?.answer.resolve(wallet.address)
    },
    onError(error) {
      // An open modal shows its own error and Retry. Privy also emits a generic error on close.
      if (!connectModalOpen && error !== "generic_connect_wallet_error")
        modalConnection?.answer.reject(error)
    },
  })
  useEffect(() => {
    updateConnectModal(isOpen)
  }, [isOpen])
  // Privy reports a cancelled or failed sign-in here (for example an origin not allowed for this app ID).
  const { login } = useLogin({
    onComplete: ({ user, wasAlreadyAuthenticated, loginMethod, loginAccount }) => {
      if (wasAlreadyAuthenticated && devnetLogin) return
      let address: string | null | undefined
      const linked = linkedWallets(user)
      const loginAddress =
        loginMethod === "siws" &&
        loginAccount?.type === "wallet" &&
        loginAccount.chainType === "solana"
          ? loginAccount.address
          : undefined
      if (!wasAlreadyAuthenticated && loginMethod === "siws")
        address = loginAddress ? loginWallet(linked, loginAddress) : null
      finishLogin(
        wasAlreadyAuthenticated ? "existing" : "success",
        user.id,
        address,
        loginAddress ??
          (loginMethod === "siws"
            ? undefined
            : walletAccess(linked, [], null, false).account?.address),
      )
    },
    onError: (error) => {
      const visible = !!document.getElementById("privy-modal-content")?.getClientRects().length
      finishLogin(isWalletCancellation(error) ? "cancelled" : visible ? "handled" : "error")
    },
  })
  const signing = useSignTransaction()
  const { generateSiwsMessage, loginWithSiws } = useLoginWithSiws()
  useEffect(() => {
    actions = {
      login,
      logout,
      wallets,
      signing,
      siws: { generateSiwsMessage, loginWithSiws },
      connectWallet,
    }
    if (ready && start === starts) resolveReady?.()
    const linked = linkedWallets(user)
    const externalOnly =
      linked.length > 0 && linked.every((wallet) => !isEmbeddedClient(wallet.client))
    publishProviderSession(
      {
        ready: ready && (!authenticated || (!!user && (walletsReady || externalOnly))),
        authenticated,
        wallets: wallets
          .filter(signingAccount)
          .map((wallet) => connectedWallet(wallet.address, wallet.standardWallet.name)),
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
  }, [
    start,
    ready,
    authenticated,
    user,
    wallets,
    walletsReady,
    login,
    logout,
    signing,
    generateSiwsMessage,
    loginWithSiws,
    connectWallet,
  ])
  // Runs after the session above is published.
  useEffect(() => {
    const login = devnetLogin
    if (!login || (login.restarted && (!ready || start !== starts))) return
    const linked = linkedWallets(user)
    if (!user || !linked.some((wallet) => wallet.address === login.address)) {
      if (!login.restarted) return
      devnetLogin = undefined
      return finishLogin("error")
    }
    const finish = () => {
      devnetLogin = undefined
      if (leaving) finishLogin("cancelled")
      else finishLogin("success", user.id, loginWallet(linked, login.address), login.address)
    }
    if (login.restarted) {
      // A draw that waits for this sign-in asks this wallet next.
      if (signer(login.address)) return finish()
      const timer = setTimeout(finish, RESTORED_WALLET_MS)
      return () => clearTimeout(timer)
    }
    if (login.attempt === modalTurn) {
      login.restarted = true
      restart()
    }
    // The buyer closed the window first. One opened since then stays open.
    else if (!isOpen) finish()
  }, [start, ready, user, wallets, isOpen])
  return null
}

/** Signs in with a message for Devnet while Privy's window waits for its own message, which names mainnet. Privy
 * has no call that closes its window, so the provider starts again and reads the session it has just saved. */
async function signInOnDevnet(address: string, sign: (message: Uint8Array) => Promise<Uint8Array>) {
  if (!actions) throw new Error("Sign-in is not ready.")
  const { generateSiwsMessage, loginWithSiws } = actions.siws
  const attempt = modalTurn
  const message = await generateSiwsMessage({ address, chain: CHAIN })
  const signature = await sign(new TextEncoder().encode(message))
  if (attempt !== modalTurn) throw new Error("User cancelled the sign-in.")
  devnetLogin = { address, attempt, restarted: false }
  try {
    await loginWithSiws({
      message,
      signature: btoa(String.fromCharCode(...signature)),
      walletClientType: "phantom",
      connectorType: "solana_adapter",
    })
  } catch (error) {
    devnetLogin = undefined
    throw error
  }
}

/** Privy stays unready when it cannot read the saved session. A reload reads it again, after a sign-out that waits
 * and never during a purchase. */
function restart() {
  if (!render) return
  const restarted = (restarting = Promise.withResolvers<void>())
  resolveReady = () => {
    resolveReady = undefined
    restarting = undefined
    restarted.resolve()
  }
  render()
  const reload = async () => {
    restarted.resolve()
    await leaving?.catch(() => {})
    if (restarting !== restarted) return
    if (purchaseOpen()) setTimeout(() => void reload(), PURCHASE_POLL_MS)
    else location.reload()
  }
  setTimeout(() => {
    if (restarting === restarted) void reload()
  }, RESTART_MS)
}

function mount(rpcUrl: string, started?: Root): Root {
  const host = document.getElementById("privy-root")
  if (!host) throw new Error("The shared layout is missing its Privy host.")
  const wss = rpcUrl.replace(/^http/, "ws")
  // Privy uses app links on phones and tablets, including iPads using a desktop user agent.
  const mobileWalletBrowser =
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    navigator.platform.includes("iPad") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const root = started ?? createRoot(host)
  render = () => mount(rpcUrl, root)
  root.render(
    e(PrivyProvider, {
      key: ++starts,
      appId: PRIVY_APP_ID,
      config: {
        loginMethodsAndOrder: {
          primary: ["email", "phantom", "solflare"],
          overflow: [
            "detected_solana_wallets",
            "backpack",
            "jupiter",
            "okx_wallet",
            "bitget_wallet",
            "binance",
            ...(mobileWalletBrowser ? [] : (["wallet_connect_qr_solana"] as const)),
          ],
        },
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
      children: e(Bridge, { start: starts }),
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
      render = undefined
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
export async function login() {
  await restarting?.promise
  actions?.login()
}
export function logout() {
  // The answer to a session read that is still open would sign the buyer in again.
  const work = (async () => {
    await restarting?.promise
    await actions?.logout()
  })()
  return (leaving = work.finally(() => {
    leaving = undefined
  }))
}

function untilAborted<T>(signal: AbortSignal, work: Promise<T>, timeout?: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer =
      timeout === undefined
        ? undefined
        : setTimeout(() => fail(new Error("The wallet did not respond.")), timeout)
    const clear = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
    const fail = (error: unknown) => {
      clear()
      reject(error)
    }
    const abort = () => fail(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    void work.then((value) => {
      clear()
      resolve(value)
    }, fail)
  })
}

export async function connect(account: LinkedWallet | undefined, signal: AbortSignal) {
  if (!actions) throw new Error("Sign in first.")
  signal.throwIfAborted()
  const client = account?.client && walletClientName(account.client)
  const direct = client
    ? getWallets()
        .get()
        .find(
          (wallet) =>
            walletClientName(wallet.name) === client &&
            wallet.chains.some((chain) => chain.startsWith("solana:")),
        )
    : undefined
  const feature = direct?.features["standard:connect"] as
    | { connect?: () => Promise<{ accounts: readonly { address: string }[] }> }
    | undefined
  if (direct && typeof feature?.connect === "function") {
    if (!supportsSigning(direct)) throw new Error("The wallet cannot sign transactions.")
    const { accounts } = await untilAborted(signal, feature.connect(), EXTENSION_APPROVAL_MS)
    const selected = accounts.find((wallet) => wallet.address === account?.address) ?? accounts[0]
    if (!selected) throw new Error("The wallet returned no account.")
    return selected.address
  }
  const answer = Promise.withResolvers<string>()
  const attempt = (modalConnection = {
    answer,
    opening: connectModalOpen
      ? undefined
      : setTimeout(
          () => answer.reject(new Error("The wallet window did not open.")),
          MODAL_OPEN_MS,
        ),
  })
  try {
    actions.connectWallet({
      walletChainType: "solana-only",
      // Keep Privy's default list here because loginMethodsAndOrder also replaces it globally.
      walletList: [
        "detected_ethereum_wallets",
        "detected_solana_wallets",
        "metamask",
        "coinbase_wallet",
        "rainbow",
        "robinhood_wallet",
        "base_account",
        "wallet_connect",
        "phantom",
      ],
    })
    return await untilAborted(signal, answer.promise)
  } finally {
    clearTimeout(attempt.opening)
    if (modalConnection === attempt) modalConnection = undefined
  }
}

function signer(address: string) {
  return actions?.wallets.find((wallet) => wallet.address === address && signingAccount(wallet))
}

export const canSign = (address: string) => !!signer(address)

export async function sign(
  bytes: Uint8Array,
  address: string,
  external: boolean,
): Promise<WalletSignature> {
  const wallet = signer(address)
  if (!actions || !wallet) throw new Error("The signed-in wallet is no longer available.")
  try {
    const { signedTransaction } = await actions.signing.signTransaction({
      wallet,
      transaction: bytes,
      chain: CHAIN,
    })
    if (external && !signedTransaction?.length) return "walletDidNotSign"
    return signedTransaction
  } catch (error) {
    if (external) return "walletDidNotSign"
    throw error
  }
}
