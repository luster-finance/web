import { getWallets } from "@wallet-standard/app"
import type { Wallet, WalletAccount, WalletEventsWindow } from "@wallet-standard/base"

type Connect = {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }>
}
type Disconnect = { disconnect(): Promise<void> }
type Change = (change: { accounts?: readonly WalletAccount[] }) => void
type Events = { on(event: "change", listener: Change): () => void }
type Input = { account: WalletAccount; message?: Uint8Array }
type Sign = (...inputs: Input[]) => Promise<readonly unknown[]>

/** The sign-in that asks for a message. */
export type SignIn = {
  /** Changes when the buyer closes the sign-in window or opens another. */
  attempt(): unknown
  /** Signs in with a message for Devnet instead. `sign` asks the same account. */
  onDevnet(address: string, sign: (message: Uint8Array) => Promise<Uint8Array>): Promise<void>
}

const RELEASE_MS = 2_000

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined

/** Phantom no longer accepts requests from this page: https://docs.phantom.com/solana/errors */
const isUnauthorized = (error: unknown) => codeOf(error) === 4100

/** Phantom refuses a sign-in message that names another chain than the one it is switched to, without showing it.
 * Privy names mainnet by default (`externalWallets.solana.chain` in its types). */
const isWrongChain = (error: unknown, message?: Uint8Array) =>
  codeOf(error) !== 4001 &&
  (codeOf(error) === -32000 ||
    /chain ID does not match/i.test(error instanceof Error ? error.message : String(error))) &&
  /^Chain ID: (?:solana:)?mainnet$/m.test(new TextDecoder().decode(message))

/** Phantom can stop accepting the page without a `disconnect` event. The wallet then keeps its account, and
 * `standard:connect` answers with it instead of asking the app. Dropping the account makes the next connect ask. */
async function release(wallet: Wallet) {
  if (!wallet.accounts.length) return
  const feature = wallet.features["standard:disconnect"] as Disconnect | undefined
  await Promise.race([
    feature?.disconnect().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, RELEASE_MS)),
  ])
}

type AskApp = () => Promise<{ publicKey: { toString(): string } }>
/** Asks the app itself, for a wallet that still holds an account the app has dropped. */
function connectApp() {
  const provider = (window as { phantom?: { solana?: { connect: AskApp } } }).phantom?.solana
  if (!provider) throw new Error("Phantom is not available.")
  return provider.connect()
}

/** The same Phantom, except after it refuses a request as unauthorized. A sign-in message then connects once and
 * asks again, for the same account only. A transaction is never asked for twice: the buyer's next press connects.
 * A mainnet message that a Phantom on Devnet refuses is replaced once. */
export function reconnectingWallet(
  wallet: Wallet,
  signIn: SignIn,
  askApp: AskApp = connectApp,
): Wallet {
  // Set from an unauthorized refusal until the same account is connected again.
  let lost = false
  // Set while the wallet holds an account that it could not release. The page then sees no account.
  let stale = false
  const listeners = new Set<Change>()
  const accounts = () => (stale ? [] : wallet.accounts)
  const current = (address: string) => accounts().find((account) => account.address === address)
  const setStale = (next: boolean) => {
    if (stale === next) return
    stale = next
    for (const listener of listeners) listener({ accounts: accounts() })
  }

  async function drop() {
    if (!stale) await release(wallet)
    if (wallet.accounts.length) setStale(true)
  }

  async function connect(...input: Parameters<Connect["connect"]>) {
    if (stale) {
      if (input[0]?.silent) return { accounts: [] }
      const { publicKey } = await askApp()
      // The wallet can hear of another account later than the page does.
      if (!wallet.accounts.some(({ address }) => address === publicKey.toString()))
        throw new Error("A different wallet is connected.")
      setStale(false)
    }
    return (wallet.features["standard:connect"] as Connect).connect(...input)
  }

  const signMessage =
    (sign: Sign): Sign =>
    async (...inputs) => {
      const attempt = signIn.attempt()
      const check = () => {
        if (signIn.attempt() !== attempt) throw new Error("User cancelled the sign-in.")
      }
      const known = () => inputs.every(({ account }) => current(account.address))
      const request = (message?: Uint8Array) =>
        sign(
          ...inputs.map((input) => ({
            ...input,
            ...(message && { message }),
            account: current(input.account.address) ?? input.account,
          })),
        )
      const ask = async () => {
        try {
          return await request()
        } catch (error) {
          const [input] = inputs
          if (!input || !isWrongChain(error, input.message)) throw error
          check()
          await signIn.onDevnet(input.account.address, async (message) => {
            check()
            const [output] = (await request(message)) as { signature: Uint8Array }[]
            check()
            if (!output) throw new Error("The wallet returned no signature.", { cause: error })
            return output.signature
          })
          // The buyer is signed in, and the window that waits for this message is gone.
          return new Promise<never>(() => {})
        }
      }
      if (!lost || known()) {
        try {
          return await ask()
        } catch (error) {
          if (!isUnauthorized(error)) throw error
        }
      }
      lost = true
      await drop()
      check()
      await connect()
      check()
      if (!known()) throw new Error("A different wallet is connected.")
      lost = false
      return ask()
    }

  const signTransaction =
    (sign: Sign): Sign =>
    async (...inputs) => {
      try {
        return await sign(...inputs)
      } catch (error) {
        if (isUnauthorized(error)) await drop()
        throw error
      }
    }

  return {
    version: wallet.version,
    name: wallet.name,
    icon: wallet.icon,
    chains: wallet.chains,
    get accounts() {
      return accounts()
    },
    get features() {
      const { features } = wallet
      const events = features["standard:events"] as Events | undefined
      const message = features["solana:signMessage"] as { signMessage: Sign } | undefined
      const transaction = features["solana:signTransaction"] as
        | { signTransaction: Sign }
        | undefined
      return {
        ...features,
        "standard:connect": { ...(features["standard:connect"] as Connect), connect },
        ...(events && {
          "standard:events": {
            ...events,
            on(event: "change", listener: Change) {
              listeners.add(listener)
              const off = events.on(event, (change) => {
                // The wallet knows its account again, or knows that it has none.
                stale = false
                listener(change)
              })
              return () => {
                listeners.delete(listener)
                off()
              }
            },
          },
        }),
        ...(message && {
          "solana:signMessage": { ...message, signMessage: signMessage(message.signMessage) },
        }),
        ...(transaction && {
          "solana:signTransaction": {
            ...transaction,
            signTransaction: signTransaction(transaction.signTransaction),
          },
        }),
      }
    },
  }
}

/** Registers the reconnecting Phantom ahead of the one the app injected. Privy and `connect` use the first wallet
 * of a name. Call before the first `getWallets()`. */
export function registerReconnectingPhantom(signIn: SignIn) {
  const target = window as unknown as WalletEventsWindow
  const phantoms = (wallets: readonly Wallet[]) =>
    wallets
      .filter(({ name }) => name === "Phantom")
      .map((wallet) => reconnectingWallet(wallet, signIn))
  const found: Wallet[] = []
  const app = <T extends string>(type: T, detail: unknown) => new CustomEvent(type, { detail })
  target.dispatchEvent(
    app("wallet-standard:app-ready", {
      register(...wallets: Wallet[]) {
        found.push(...phantoms(wallets))
        return () => {}
      },
    }) as never,
  )
  // A Phantom that is injected after this page has started. The registry adds its own listener for this below.
  target.addEventListener("wallet-standard:register-wallet", ({ detail: offer }) =>
    offer({ register: (...wallets) => getWallets().register(...phantoms(wallets)) }),
  )
  // The first `getWallets()` announces the registry with one event, and Phantom listens already. Chromium calls the
  // listeners of `window` in the order they were added, capturing or not, so no listener added here comes first.
  // The wallets go in just before the event instead.
  const dispatch = window.dispatchEvent
  window.dispatchEvent = (event) => {
    getWallets().register(...found)
    return dispatch.call(window, event)
  }
  try {
    getWallets()
  } finally {
    window.dispatchEvent = dispatch
  }
}
