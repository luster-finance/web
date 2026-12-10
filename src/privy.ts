import { emit, onceDuringConsent } from "./analytics/browser"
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
let rpc = "https://api.devnet.solana.com"
let loading: Promise<typeof import("./privy-provider")> | undefined
function provider() {
  if (!loading) {
    publish({ ready: false, error: null })
    loading = import("./privy-provider")
      .then(async (sdk) => {
        await sdk.start(rpc)
        return sdk
      })
      .catch((error: unknown) => {
        loading = undefined
        publish({ ready: true, error: error instanceof Error ? error.message : String(error) })
        throw error
      })
  }
  return loading
}

export const session = () => state
export function onSession(listener: (s: Session) => void) {
  listeners.add(listener)
  listener(state)
  return () => listeners.delete(listener)
}
export function publish(next: Partial<Session>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener(state)
}

// ?signer=injected bypasses Privy and signs with the browser's Wallet Standard wallet. It exists for
// automated Devnet runs with a dedicated test key and is labelled as such everywhere it shows.
const injected = new URLSearchParams(location.search).get("signer") === "injected"

let loginResult: (() => void) | undefined
export function finishLogin(success: boolean) {
  if (success) loginResult?.()
  loginResult = undefined
}
function beginLogin() {
  emit("login_start", {})
  loginResult = onceDuringConsent(() => emit("login", {}))
}
export const signIn = async () => {
  if (injected) {
    if (!state.authenticated) beginLogin()
    try {
      await connectInjected()
      finishLogin(true)
    } catch (error) {
      finishLogin(false)
      throw error
    }
    return
  }
  const sdk = await provider()
  if (!state.authenticated) {
    beginLogin()
    sdk.login()
  }
}
export const signOut = async () => {
  if (!injected) return (await provider()).logout()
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
  const sdk = await provider()
  // Privy shows its own confirmation for the embedded wallet inside the page; an open sheet would cover it.
  const { withoutSheets } = await import("./edition/sheet.ts")
  return withoutSheets(() => sdk.sign(bytes, address))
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

// Restore an existing session or finish a redirected login before showing account controls.
export function mountPrivy(rpcUrl: string) {
  rpc = rpcUrl
  if (!injected) {
    let restore = [...new URLSearchParams(location.search).keys()].some((key) =>
      key.startsWith("privy_"),
    )
    try {
      restore ||= Object.keys(localStorage).some((key) => key.startsWith("privy:"))
    } catch {
      restore = true
    }
    if (restore) {
      void provider().catch(() => {})
      return
    }
  }
  if (!loading) publish({ ready: true })
}
