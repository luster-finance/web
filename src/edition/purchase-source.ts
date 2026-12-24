// Where the page's purchase comes from. The review builds replace this module with sample data
// (vite.config.ts), so nothing else on the page knows which one it is talking to.
import { clusters } from "../clusters"
import type { BlockAnswer } from "../gacha/block-check"
import { within } from "../gacha/deadline"
import { requestDrawQuote, readIntake } from "../gacha/draw-quote"
import type { NetworkCost } from "../gacha/network-cost"
import type { PurchaseServices } from "../gacha/purchase"
import { purchaseRecord, type SavedPurchase } from "../gacha/purchase-record"
import type { Pool, PurchaseState } from "../gacha/purchase-view"
import { canSignTransaction, isWalletCancellation, signTransaction } from "../privy"
import { refresh } from "../v3/api"
import { readBalance } from "./deposit"
import { balanceForDraw, networkCost } from "./draw-balance"

export type PurchaseSource = {
  /** What is already known before the first read. */
  start: Partial<PurchaseState>
  services: PurchaseServices<SavedPurchase>
  /** Whether this wallet's browser record still has the same purchase to open. */
  hasOpen?(ticket: string): boolean
  /** Compares a delivered draw's block value and saves the answer. Null once the page has moved on. */
  checkBlock(result: SavedPurchase): Promise<BlockAnswer | null>
  /** Asks for an index run, so the lists show the coin before the next scheduled one. */
  indexDelivery(): Promise<unknown>
  /** The newest delivered purchase whose block value has no answer yet. */
  unchecked?: SavedPurchase
  /** The review builds switch between samples on one page. The live source is never replaced. */
  replaced?: Promise<void>
}
export type PurchaseSourceOptions = {
  /** The signed-in wallet's address, or null for a visitor. */
  wallet: string | null
  price: number
  /** Whether the page still belongs to this wallet. */
  active: () => boolean
  /** What the index last said about the pool. */
  indexedPool: () => Exclude<Pool, "busy" | "unreadable">
  signal: AbortSignal
}

/** An index run reads the whole pool before it answers. After this the page reads the lists as they are. */
const INDEX_MS = 30_000

const { rpc, genesisHash, programId } = clusters.devnet
const recordOf = (wallet: string) =>
  purchaseRecord(localStorage, { program: programId, buyer: wallet })

/** The buyer's finished purchases in this browser, newest first. */
export const savedPurchases = (wallet: string) => recordOf(wallet).read()

/** Opening a saved result in Pulls also catches up a purchase whose pack never reached its result. */
export function seeSavedPurchase(wallet: string, ticket: string) {
  const record = recordOf(wallet)
  const result = record
    .read()
    .results.find((entry) => entry.ticket === ticket && entry.buyer === wallet)
  if (!result) return
  try {
    record.deliver(ticket, result, true)
  } catch (error) {
    reportError(error)
  }
}

/** One purchase at a time for a buyer, across tabs. The other tab holds the lock while its wallet is open. */
const lock = <T>(key: string, run: () => Promise<T>) =>
  navigator.locks.request(key, { ifAvailable: true }, async (held) => (held ? run() : null))

export async function purchaseSource({
  wallet,
  price,
  active,
  indexedPool,
  signal,
}: PurchaseSourceOptions): Promise<PurchaseSource> {
  let current: NetworkCost | undefined
  const shared = {
    readIntake: () => readIntake(signal),
    async readCost() {
      current = await networkCost(false)
      return current.cost
    },
  }
  // A visitor cannot buy, so the page answers from the index and downloads no Solana library. The chain decides
  // once a wallet is connected.
  if (!wallet)
    return {
      start: { pool: indexedPool() },
      services: {
        ...shared,
        readPool: async () => indexedPool(),
        canPay: async () => false,
        buy: async () => "unprepared",
        readPurchase: () => Promise.reject(new Error("A visitor has no purchase")),
      },
      checkBlock: async () => null,
      indexDelivery: async () => {},
    }

  const [{ Connection }, chain, block] = await Promise.all([
    import("@solana/web3.js"),
    import("../gacha/purchase-chain"),
    import("../gacha/block-value"),
  ])
  const record = recordOf(wallet)
  const { open, results } = record.read()
  return {
    start: open
      ? { own: { stage: "sent", paid: open.paid, signature: open.signature, ticket: open.ticket } }
      : { pool: indexedPool() },
    services: {
      ...shared,
      async canPay(cost) {
        const balance = await readBalance(wallet, false)
        if (balance === null || !current) throw new Error("The wallet's balance is not known")
        return balance >= balanceForDraw(price, { ...current, cost })
      },
      ...chain.purchaseChain({
        connection: new Connection(rpc, {
          commitment: "confirmed",
          disableRetryOnRateLimit: true,
        }),
        genesisHash,
        buyer: wallet,
        price,
        record,
        active,
        canSign: () => canSignTransaction(wallet),
        quote: (request) => requestDrawQuote({ ...request, signal }),
        signTransaction,
        isCancellation: isWalletCancellation,
        lock,
      }),
    },
    hasOpen: record.hasOpen,
    checkBlock: (result) => block.checkSavedBlockValue(result, record, { active }),
    indexDelivery: () => within(INDEX_MS, refresh({ force: true })),
    unchecked: results[0]?.check || results[0]?.ticket === open?.ticket ? undefined : results[0],
  }
}
