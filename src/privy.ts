import { emit, onceThisSession } from "./analytics/browser"
import { showOperationFailure } from "./operation-notice"
import { supported, type SigningWallet, type WalletAccount } from "./wallet-ui"
type SessionWallet = { address: string; label: string }
export type Session = {
  ready: boolean
  authenticated: boolean
  user: { id: string | null; email: string | null; method: string | null } | null
  wallet: SessionWallet | null
  wallets: SessionWallet[]
}
export const CHAIN = "solana:devnet"

const listeners = new Set<(s: Session) => void>()
let state: Session = {
  ready: false,
  authenticated: false,
  user: null,
  wallet: null,
  wallets: [],
}
let rpc = "https://api.devnet.solana.com"
let loading: Promise<typeof import("./privy-provider")> | undefined
let authRevision = 0
function provider() {
  if (!loading) {
    publish({ ready: false })
    const startup = new AbortController()
    const sdk = import("./privy-provider").then(async (module) => {
      startup.signal.throwIfAborted()
      await module.start(rpc, startup.signal)
      return module
    })
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("Sign-in timed out")
        startup.abort(error)
        reject(error)
      }, 12_000)
    })
    loading = Promise.race([sdk, timeout])
      .catch((error) => {
        loading = undefined
        publish({ ready: true })
        throw error
      })
      .finally(() => clearTimeout(timer))
  }
  return loading
}

export const session = () => state
export function onSession(listener: (s: Session) => void) {
  listeners.add(listener)
  listener(state)
  return () => listeners.delete(listener)
}
function publish(next: Partial<Session>) {
  const updated = { ...state, ...next }
  if (
    updated.authenticated !== state.authenticated ||
    updated.user?.id !== state.user?.id ||
    updated.wallet?.address !== state.wallet?.address
  )
    authRevision++
  state = updated
  for (const listener of listeners) listener(state)
}

let logoutPending: Promise<void> | undefined
let loggedOutUser: string | null | undefined
let loginSnapshot: Session | undefined
export function publishProviderSession(next: Session) {
  if (next.authenticated && (next.user?.id ?? null) === loggedOutUser) {
    if (next.ready && loginAttempt) loginSnapshot = next
    return
  }
  if (!next.ready) {
    if (next.authenticated && next.user && next.user.id !== state.user?.id && state.ready)
      publish({ ready: false, authenticated: false, user: null, wallet: null, wallets: [] })
    return
  }
  publish(next)
}

// ?signer=injected bypasses Privy and signs with the browser's Wallet Standard wallet. It exists for
// automated Devnet runs with a dedicated test key and is labelled as such everywhere it shows.
const injected = new URLSearchParams(location.search).get("signer") === "injected"

type LoginResult = "success" | "existing" | "cancelled" | "handled" | "error"
let loginPending: Promise<boolean> | undefined
let loginAttempt: PromiseWithResolvers<LoginResult> | undefined
export function finishLogin(result: LoginResult, userId?: string) {
  if (userId && userId === loggedOutUser) {
    loggedOutUser = undefined
    if (loginSnapshot?.user?.id === userId) publishProviderSession(loginSnapshot)
  }
  loginSnapshot = undefined
  loginAttempt?.resolve(result)
}
function beginLogin() {
  emit("login_start", {})
  return onceThisSession(() => emit("login", {}))
}
async function attemptSignIn(retry: () => void) {
  const complete = beginLogin()
  try {
    if (injected) {
      await connectInjected()
      complete()
      return true
    }
    const sdk = await provider()
    if (state.authenticated) return true
    const attempt = (loginAttempt = Promise.withResolvers<LoginResult>())
    sdk.login()
    const result = await attempt.promise
    if (result === "success") complete()
    if (result === "error") showOperationFailure("login", retry)
    return result === "success" || result === "existing"
  } catch (error) {
    if (!isWalletCancellation(error)) showOperationFailure("login", retry)
    return false
  } finally {
    loginAttempt = undefined
    loginSnapshot = undefined
  }
}

export async function signIn(afterLogin?: () => void) {
  if (!state.authenticated) {
    if (!loginPending) {
      const revision = ++authRevision
      loginPending = attemptSignIn(() => {
        if (revision === authRevision && !state.authenticated) void signIn(afterLogin)
      }).finally(() => {
        loginPending = undefined
      })
    }
    if (!(await loginPending)) return false
  }
  afterLogin?.()
  return true
}

export function isWalletCancellation(error: unknown) {
  const value = error instanceof Error ? error.message : String(error)
  return (
    (typeof error === "object" && error !== null && "code" in error && error.code === 4001) ||
    /^(?:exited_auth_flow|user_rejected(?:_request)?|user_cancelled)$|\buser (?:rejected|denied|cancell?ed)\b/i.test(
      value,
    )
  )
}
export const signOut = async () => {
  if (!injected) {
    if (logoutPending) return logoutPending
    const revision = ++authRevision
    logoutPending = provider()
      .then(async (sdk) => {
        if (revision !== authRevision) return
        loggedOutUser = state.user?.id ?? null
        try {
          await sdk.logout()
          if (loggedOutUser !== undefined && (state.user?.id ?? null) === loggedOutUser)
            publish({
              ready: true,
              authenticated: false,
              wallet: null,
              wallets: [],
              user: null,
            })
        } catch (error) {
          loggedOutUser = undefined
          throw error
        }
      })
      .catch((error) => {
        showOperationFailure("logout", () => {
          if (revision === authRevision && state.authenticated) void signOut().catch(() => {})
        })
        throw error
      })
      .finally(() => {
        logoutPending = undefined
      })
    return logoutPending
  }
  direct = null // a draw still waiting to sign must not sign with the signed-out account
  publish({ authenticated: false, wallet: null, wallets: [], user: null })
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
  return (await provider()).sign(bytes, address)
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
