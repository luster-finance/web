import { getWallets } from "@wallet-standard/app"
import type { Wallet, WalletAccount, WalletEventsWindow } from "@wallet-standard/base"

type Connect = { connect(): Promise<{ accounts: readonly WalletAccount[] }> }
type Disconnect = { disconnect(): Promise<void> }
type Input = { account: WalletAccount }
type Sign = (...inputs: Input[]) => Promise<readonly unknown[]>

const RELEASE_MS = 2_000

/** Phantom no longer accepts requests from this page: https://docs.phantom.com/solana/errors */
const isUnauthorized = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === 4100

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

/** The same Phantom, except after it refuses a request as unauthorized. A sign-in message then connects once and
 * asks again, for the same account only. A transaction is never asked for twice: the buyer's next press connects. */
export function reconnectingWallet(wallet: Wallet): Wallet {
  // Set from an unauthorized refusal until the same account is connected again.
  let lost = false
  const current = (address: string) =>
    wallet.accounts.find((account) => account.address === address)

  const signMessage =
    (sign: Sign): Sign =>
    async (...inputs) => {
      const known = () => inputs.every(({ account }) => current(account.address))
      const ask = () =>
        sign(
          ...inputs.map((input) => ({
            ...input,
            account: current(input.account.address) ?? input.account,
          })),
        )
      if (!lost || known()) {
        try {
          return await ask()
        } catch (error) {
          if (!isUnauthorized(error)) throw error
        }
      }
      lost = true
      await release(wallet)
      await (wallet.features["standard:connect"] as Connect).connect()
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
        if (isUnauthorized(error)) await release(wallet)
        throw error
      }
    }

  return {
    version: wallet.version,
    name: wallet.name,
    icon: wallet.icon,
    chains: wallet.chains,
    get accounts() {
      return wallet.accounts
    },
    get features() {
      const { features } = wallet
      const message = features["solana:signMessage"] as { signMessage: Sign } | undefined
      const transaction = features["solana:signTransaction"] as
        | { signTransaction: Sign }
        | undefined
      return {
        ...features,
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
export function registerReconnectingPhantom() {
  const target = window as unknown as WalletEventsWindow
  const phantoms = (wallets: readonly Wallet[]) =>
    wallets.filter(({ name }) => name === "Phantom").map(reconnectingWallet)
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
  // Phantom listens already, so only a capturing listener comes before it.
  window.addEventListener("wallet-standard:app-ready", () => getWallets().register(...found), {
    capture: true,
    once: true,
  })
  // A Phantom that is injected after this page has started.
  target.addEventListener("wallet-standard:register-wallet", ({ detail: offer }) =>
    offer({ register: (...wallets) => getWallets().register(...phantoms(wallets)) }),
  )
}
