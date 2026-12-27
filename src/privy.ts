import { emit, onceThisSession } from "./analytics/browser"
import { SOLANA_DEVNET } from "./clusters"
import { showOperationFailure } from "./operation-notice"
import {
  connectedWallet,
  isEmbeddedClient,
  noWallet,
  walletAccess,
  type ConnectedWallet,
  type LinkedWallet,
  type WalletAccess,
  type WalletConnection,
  type WalletSignature,
} from "./wallet-access"
import { supported, type SigningWallet, type WalletAccount } from "./wallet-ui"
type Identity = {
  ready: boolean
  authenticated: boolean
  user: { id: string | null; email: string | null } | null
}
export type Session = Identity & { wallet: WalletAccess }
type ProviderSession = Identity & { wallets: ConnectedWallet[]; onlyEmbeddedWallets?: boolean }
export const CHAIN = SOLANA_DEVNET

const listeners = new Set<(s: Session) => void>()
let state: Session = {
  ready: false,
  authenticated: false,
  user: null,
  wallet: noWallet,
}
let rpc = "https://api.devnet.solana.com"
// Counts sign-ins and sign-outs only. `authRevision` below also counts wallet changes and attempts.
let loginRevision = 0
let closeLogoutFailure: (() => void) | undefined
let loading: Promise<typeof import("./privy-provider")> | undefined
let authRevision = 0
let loginWallet: { user: string; address: string } | null = null
const STARTUP_MS = 12_000
// Coming back from Google, startup also finishes the sign-in. Stopping it there can keep a new buyer's session
// without a wallet, because Privy creates the wallet only in the sign-in it was stopped in.
const OAUTH_RETURN_MS = 60_000
function provider() {
  if (!loading) {
    publish({ ready: false })
    const startup = new AbortController()
    const startupLimit = new URLSearchParams(location.search).has("privy_oauth_code")
      ? OAUTH_RETURN_MS
      : STARTUP_MS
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
      }, startupLimit)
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
  const previous = state
  const updated = { ...state, ...next }
  if (
    loginWallet &&
    updated.user?.id !== loginWallet.user &&
    (updated.authenticated || state.user?.id === loginWallet.user)
  )
    loginWallet = null
  if (
    updated.authenticated !== state.authenticated ||
    updated.user?.id !== state.user?.id ||
    updated.wallet.account?.address !== state.wallet.account?.address
  )
    authRevision++
  if (state.user?.id && updated.user?.id !== state.user.id) endLogin(state.user.id)
  state = updated
  if (state.authenticated !== previous.authenticated || state.user?.id !== previous.user?.id) {
    loginRevision++
    // Its Retry belongs to the login that just ended.
    closeLogoutFailure?.()
    closeLogoutFailure = undefined
  }
  for (const listener of listeners) listener(state)
}

let logoutPending: Promise<void> | undefined
let loggedOutUser: string | null | undefined
let loginSnapshot: { identity: ProviderSession; linked: LinkedWallet[] } | undefined
let snapshot: typeof loginSnapshot
let connecting: AbortController | undefined
let selection: { user: string; address: string } | null = null
const selectionKey = "luster-wallet-selection"

function preferredWallet(user: string | null | undefined) {
  if (!user) return null
  if (selection?.user === user) return selection.address
  try {
    return localStorage.getItem(selectionKey + ":" + user)
  } catch {
    return null
  }
}

export function rememberWallet(user: string, address: string) {
  selection = { user, address }
  try {
    localStorage.setItem(selectionKey + ":" + user, address)
  } catch {
    // The current document can still use the selection.
  }
}

function forgetWallet(user: string | null) {
  selection = null
  try {
    if (user) localStorage.removeItem(selectionKey + ":" + user)
  } catch {}
}

// How the current sign-in was made: the buyer who used email or Google, or the buyer and the external wallet they used.
// A reload cannot ask Privy, so each new sign-in, sign-out and change of buyer replaces or removes both. A value that
// is missing, unreadable or another buyer's proves nothing.
const walletlessLoginKey = "luster-walletless-login"
const walletLoginKey = "luster-login-wallet"

function save(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Without storage a reload shows the wallet's confirmation and starts from the embedded wallet.
  }
}

function saved(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function saveLogin(user?: string, method?: string | null, wallet?: string | null) {
  // Privy names the Google method "google", and its linked account "google_oauth".
  const walletless = method === "email" || method === "google"
  save(walletlessLoginKey, user && walletless ? user : null)
  save(walletLoginKey, user && method === "siws" && wallet ? user + ":" + wallet : null)
}

const signedInWithoutWallet = (user: string) => saved(walletlessLoginKey) === user

function endLogin(user: string) {
  if (signedInWithoutWallet(user)) save(walletlessLoginKey, null)
  if (saved(walletLoginKey)?.startsWith(user + ":")) save(walletLoginKey, null)
}

/** The external wallet this sign-in was made with. After a reload it counts only while the buyer still has it. */
function loginAddress(user: string | null | undefined, linked: LinkedWallet[]) {
  if (!user) return null
  if (loginWallet?.user === user) return loginWallet.address
  const login = saved(walletLoginKey)
  const wallet = linked.find(
    ({ client, address }) => !isEmbeddedClient(client) && login === user + ":" + address,
  )
  return wallet?.address ?? null
}

function publishWallet() {
  if (!snapshot) return
  const { identity, linked } = snapshot
  const { wallets, onlyEmbeddedWallets: _, ...session } = identity
  const user = identity.user?.id
  publish({
    ...session,
    wallet: identity.authenticated
      ? walletAccess(
          linked,
          wallets,
          preferredWallet(user),
          !!connecting,
          loginAddress(user, linked),
        )
      : noWallet,
  })
}

export function publishProviderSession(next: ProviderSession, linked: LinkedWallet[]) {
  if (next.authenticated && (next.user?.id ?? null) === loggedOutUser) {
    if (next.ready && loginAttempt) loginSnapshot = { identity: next, linked }
    return
  }
  if (!next.ready) {
    if (next.authenticated && next.user && next.user.id !== state.user?.id && state.ready) {
      connecting?.abort()
      snapshot = undefined
      publish({ ready: false, authenticated: false, user: null, wallet: noWallet })
    }
    return
  }
  if (next.user?.id !== state.user?.id) {
    connecting?.abort()
    if (!next.authenticated && state.user?.id) forgetWallet(state.user.id)
  }
  snapshot = { identity: next, linked }
  publishWallet()
}

/** Resample the existing wallet accounts without connecting or requesting a signature. */
export async function refreshWalletNetwork(address: string, signal: AbortSignal) {
  const user = state.user
  const sdk = await loading
  if (
    !sdk ||
    !snapshot ||
    signal.aborted ||
    logoutPending ||
    state.user !== user ||
    state.wallet.signer?.address !== address
  )
    return
  const wallets = sdk.readWalletState()
  if (!wallets) return
  publishProviderSession({ ...snapshot.identity, wallets }, snapshot.linked)
}

// ?signer=injected bypasses Privy and signs with the browser's Wallet Standard wallet. It exists for
// automated Devnet runs with a dedicated test key and is labelled as such everywhere it shows.
const injected = new URLSearchParams(location.search).get("signer") === "injected"

type LoginResult = "success" | "existing" | "cancelled" | "handled" | "error"
export type LoginAccount = { user: string | null; address: string | null | undefined }
type LoginOutcome = boolean | LoginAccount | "retryable"
type LoginCompletion = { result: LoginResult; userId?: string; address: LoginAccount["address"] }
let loginPending: Promise<LoginOutcome> | undefined
let loginAttempt: PromiseWithResolvers<LoginCompletion> | undefined
export function finishLogin(
  result: LoginResult,
  userId?: string,
  wallet?: string | null,
  reportedAddress?: string | null,
  loginMethod?: string | null,
) {
  // "handled" with a buyer is a finished sign-in whose page reloads before anything else can use it.
  if (result === "success" || (result === "handled" && userId)) {
    saveLogin(userId, loginMethod, reportedAddress)
    if (userId)
      loginWallet =
        loginMethod === "siws" && reportedAddress
          ? { user: userId, address: reportedAddress }
          : null
  }
  if (userId && wallet !== undefined) {
    if (wallet) rememberWallet(userId, wallet)
    else forgetWallet(userId)
  }
  if (userId && userId === loggedOutUser) {
    loggedOutUser = undefined
    if (loginSnapshot?.identity.user?.id === userId)
      publishProviderSession(loginSnapshot.identity, loginSnapshot.linked)
  }
  if (userId && userId === snapshot?.identity.user?.id) publishWallet()
  loginSnapshot = undefined
  const address =
    reportedAddress === null
      ? undefined
      : (reportedAddress ??
        (wallet === undefined
          ? ((userId === state.user?.id ? state.wallet.account?.address : null) ?? null)
          : wallet))
  loginAttempt?.resolve({ result, userId, address })
}
function beginLogin() {
  emit("login_start", {})
  return onceThisSession(() => emit("login", {}))
}
async function attemptSignIn(retry: () => void): Promise<LoginOutcome> {
  const complete = beginLogin()
  try {
    if (injected) {
      await connectInjected()
      complete()
      return { user: null, address: state.wallet.account?.address ?? null }
    }
    const sdk = await provider()
    if (state.authenticated) return true
    const attempt = (loginAttempt = Promise.withResolvers<LoginCompletion>())
    // A sign-in cut off by a reload never reports its method, so an earlier one must not stand in for it.
    saveLogin()
    sdk.login()
    const { result, userId, address } = await attempt.promise
    if (result === "success") {
      complete()
      return userId ? { user: userId, address } : true
    }
    if (result === "error") {
      showOperationFailure("login", retry)
      return "retryable"
    }
    return result === "existing"
  } catch (error) {
    if (isWalletCancellation(error)) return false
    showOperationFailure("login", retry)
    return "retryable"
  } finally {
    loginAttempt = undefined
    loginSnapshot = undefined
  }
}

export async function signIn(
  afterLogin?: (account: LoginAccount | undefined) => void,
  onFailure?: (retryable: boolean) => void,
) {
  let outcome: LoginOutcome = true
  if (!state.authenticated) {
    if (!loginPending) {
      const revision = ++authRevision
      loginPending = attemptSignIn(() => {
        if (revision === authRevision && !state.authenticated) void signIn(afterLogin, onFailure)
      }).finally(() => {
        loginPending = undefined
      })
    }
    outcome = await loginPending
    if (outcome === false || outcome === "retryable") {
      onFailure?.(outcome === "retryable")
      return false
    }
  }
  afterLogin?.(outcome === true ? undefined : outcome)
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

const SIGNER_READY_MS = 10_000

function waitForSigner(address: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false)
    const signers = () => {
      if (snapshot?.identity.wallets.some((wallet) => wallet.address === address)) finish(true)
    }
    const finish = (result: boolean) => {
      clearTimeout(timer)
      listeners.delete(signers)
      signal.removeEventListener("abort", abort)
      resolve(result)
    }
    const abort = () => finish(false)
    const timer = setTimeout(abort, SIGNER_READY_MS)
    listeners.add(signers)
    signal.addEventListener("abort", abort, { once: true })
    signers()
  })
}

/** Called only in response to a buyer action. Accept the displayed account, or an explicit linked choice. */
export async function reconnectWallet(lifetime: AbortSignal): Promise<WalletConnection> {
  if (lifetime.aborted || logoutPending) return "cancelled"
  const { user, wallet } = state
  if (wallet.signer) return "connected"
  if (!user?.id || !snapshot || connecting || wallet.kind === "creating") return "unavailable"
  const account = snapshot.linked.find((linked) => linked.address === wallet.account?.address)
  if (isEmbeddedClient(account?.client)) return "unavailable"
  const attempt = (connecting = new AbortController())
  const signal = AbortSignal.any([attempt.signal, lifetime])
  const leaving = () => attempt.abort()
  window.addEventListener("pagehide", leaving, { once: true })
  publishWallet()
  try {
    const providerStore = await provider()
    signal.throwIfAborted()
    const address = await providerStore.connect(account, signal)
    signal.throwIfAborted()
    if (state.user?.id !== user.id || logoutPending) return "cancelled"
    if (
      !snapshot?.linked.some((linked) => linked.address === address) ||
      (account && account.address !== address)
    )
      return "mismatch"
    if (!(await waitForSigner(address, signal))) return signal.aborted ? "cancelled" : "unavailable"
    signal.throwIfAborted()
    if (state.user?.id !== user.id || logoutPending) return "cancelled"
    if (
      !snapshot?.linked.some((linked) => linked.address === address) ||
      !providerStore.canSign(address)
    )
      return "unavailable"
    if (!account) {
      loginWallet = null
      save(walletLoginKey, null)
      rememberWallet(user.id, address)
      publishWallet()
    }
    return "connected"
  } catch (error) {
    return signal.aborted ||
      logoutPending ||
      state.user?.id !== user.id ||
      isWalletCancellation(error)
      ? "cancelled"
      : "unavailable"
  } finally {
    window.removeEventListener("pagehide", leaving)
    connecting = undefined
    publishWallet()
  }
}

export const signOut = async () => {
  if (!injected) {
    if (logoutPending) return logoutPending
    const revision = ++authRevision
    const login = loginRevision
    connecting?.abort()
    logoutPending = provider()
      .then(async (sdk) => {
        if (revision !== authRevision) return
        loggedOutUser = state.user?.id ?? null
        const user = loggedOutUser
        try {
          await sdk.logout()
          forgetWallet(user)
          if (loggedOutUser !== undefined && (state.user?.id ?? null) === loggedOutUser) {
            snapshot = undefined
            publish({
              ready: true,
              authenticated: false,
              wallet: noWallet,
              user: null,
            })
          }
        } catch (error) {
          loggedOutUser = undefined
          throw error
        }
      })
      .catch((error) => {
        closeLogoutFailure?.()
        closeLogoutFailure = undefined
        if (login === loginRevision)
          closeLogoutFailure = showOperationFailure("logout", () => {
            if (login === loginRevision && state.authenticated) void signOut().catch(() => {})
          })
        throw error
      })
      .finally(() => {
        logoutPending = undefined
      })
    return logoutPending
  }
  direct = null // a draw still waiting to sign must not sign with the signed-out account
  publish({ authenticated: false, wallet: noWallet, user: null })
}

export type SignTransactionUIOptions = { showWalletUIs: false }

/** Whether this is the wallet Privy holds for the buyer, however they signed in. */
export const isEmbeddedWallet = (address: string) =>
  !!snapshot?.linked.some((wallet) => isEmbeddedClient(wallet.client) && wallet.address === address)

/** Whether this is the buyer's own embedded wallet in a session known to have started without an external wallet. */
export function embeddedWalletSession(address: string) {
  const user = state.user?.id
  if (!user || !snapshot || snapshot.identity.user?.id !== user) return false
  const { identity } = snapshot
  if (!isEmbeddedWallet(address)) return false
  return identity.onlyEmbeddedWallets === true || signedInWithoutWallet(user)
}

// Asks the signed-in wallet to sign a serialized transaction.
// `address` is the wallet the caller built the transaction for; signing fails if that is no longer the session's wallet.
export async function signTransaction(
  bytes: Uint8Array,
  address: string,
  uiOptions?: SignTransactionUIOptions,
): Promise<WalletSignature> {
  if (logoutPending || state.wallet.signer?.address !== address)
    throw new Error(
      "You signed out or switched wallets. Sign in with the same wallet to continue this draw.",
    )
  if (injected) {
    if (!direct) throw new Error("Connect the wallet first.")
    try {
      const [out] = await direct.wallet.features["solana:signTransaction"].signTransaction({
        account: direct.account,
        chain: CHAIN,
        transaction: bytes,
      })
      return out?.signedTransaction.length ? out.signedTransaction : "walletDidNotSign"
    } catch {
      return "walletDidNotSign"
    }
  }
  const sdk = await provider()
  if (logoutPending || state.wallet.signer?.address !== address)
    throw new Error("The signed-in wallet is no longer available.")
  const external =
    snapshot?.linked.some(
      (wallet) => wallet.address === address && !isEmbeddedClient(wallet.client),
    ) ?? false
  return uiOptions && embeddedWalletSession(address)
    ? sdk.sign(bytes, address, external, uiOptions)
    : sdk.sign(bytes, address, external)
}

export async function canSignTransaction(address: string) {
  if (logoutPending || state.wallet.signer?.address !== address) return false
  if (injected) return direct?.account.address === address
  const sdk = await provider()
  return !logoutPending && state.wallet.signer?.address === address && sdk.canSign(address)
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
  const signer = connectedWallet(
    account.address,
    wallet.name + " (direct, not Privy)",
    account.chains,
  )
  publish({
    ready: true,
    authenticated: true,
    wallet: { kind: "connected", account: signer, signer },
    user: { id: null, email: null },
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
