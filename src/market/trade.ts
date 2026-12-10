// Builds, checks and sends the marketplace transactions of the signed-in wallet. Loaded only when a trade
// dialog opens, so pages that never trade do not download the Solana libraries for it.
//
// Before anything is signed the order is read again from the chain and compared with what the dialog showed:
// a listing whose price or seller changed, or an offer that was withdrawn, stops here with a plain message. The
// program enforces the same terms (expected price, minimum proceeds), so a change between this check and
// confirmation fails the transaction instead of settling on other terms.
import { Buffer } from "buffer"

import { Connection, PublicKey, type TransactionInstruction } from "@solana/web3.js"

import { chain } from "../chain.ts"
import { marketplace, readCoin } from "../contracts/marketplace.ts"
import { errorDetails } from "../errors.ts"
import {
  checkPrevious,
  ExpiredSubmission,
  SignatureCancelled,
  signAndSend,
  type SendStage,
} from "../solana/send.ts"
import type { Royalties } from "./fees.ts"
import { TermsChanged, TradeError, agreedProceeds } from "./terms.ts"
import type { ListingView, MarketPolicy, OfferView } from "./types"

export type TradeAction =
  | { kind: "buy"; listing: ListingView }
  /** `minProceeds` is what the dialog showed the seller for this price. It goes on chain unchanged. */
  | { kind: "list"; asset: string; price: bigint; minProceeds: bigint; days: number }
  | { kind: "reprice"; listing: ListingView; price: bigint; minProceeds: bigint; days: number }
  | { kind: "delist"; listing: ListingView }
  | { kind: "offer"; asset: string; price: bigint; days: number }
  | { kind: "cancel"; offer: OfferView }
  /** `listing` is the seller's own listing of the coin, when it is listed: it is returned in the same transaction. */
  | { kind: "accept"; offer: OfferView; minProceeds: bigint; listing: ListingView | null }

// The Solana libraries expect Node's Buffer as a global.
globalThis.Buffer ??= Buffer

export { TermsChanged, TradeError } from "./terms.ts"
export { PendingTrade } from "../solana/send.ts"

const DAY = 86_400
// Network fee plus the rent of a listing or offer account, which comes back when the order closes.
const HEADROOM = 5_000_000n

let shared: Connection | undefined
const connection = () =>
  (shared ??= new Connection(chain.rpc, { commitment: "confirmed", disableRetryOnRateLimit: true }))

/** What a sale of this coin pays, read from the chain: the market's fee and the coin's royalties. */
export async function terms(policy: MarketPolicy, asset: string) {
  const client = marketplace(connection(), new PublicKey(policy.program))
  const coin = { asset: new PublicKey(asset), collection: new PublicKey(policy.collection) }
  const [market, core] = await Promise.all([client.readMarket(), readCoin(connection(), coin)])
  if (!market) throw new TradeError("The marketplace is not set up on this network yet.")
  const onChain: { feeBps: number; paused: boolean; treasury: PublicKey } = market.policy
  return {
    feeBps: onChain.feeBps,
    paused: onChain.paused,
    treasury: onChain.treasury,
    owner: core.owner,
    royalties: core.royalties,
  }
}
export type Terms = Awaited<ReturnType<typeof terms>>
export type Quote = Pick<Terms, "feeBps" | "royalties" | "paused">
export async function trade(
  action: TradeAction,
  policy: MarketPolicy,
  wallet: string,
  onStage: (stage: "check" | SendStage) => void,
  shown: Quote,
  receipt: string,
) {
  onStage("check")
  const c = connection()
  if (chain.genesisHash && (await c.getGenesisHash()) !== chain.genesisHash)
    throw new TradeError("The RPC is not the expected Solana cluster. Nothing was sent.")
  const order =
    "offer" in action
      ? action.offer.order
      : "listing" in action && action.listing
        ? action.listing.order
        : "asset" in action
          ? action.asset
          : ""
  const key = `luster-market:${c.rpcEndpoint}:${policy.program}:${wallet}:${action.kind}:${order}`
  return navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new TradeError("This order is being submitted in another tab.")
    const previous = await checkPrevious(c, key)
    if (previous) return previous
    const signature = await submitOrder(action, policy, wallet, onStage, shown, key, receipt)
    return { signature, receipt }
  })
}

async function submitOrder(
  action: TradeAction,
  policy: MarketPolicy,
  wallet: string,
  onStage: (stage: SendStage) => void,
  shown: Quote,
  key: string,
  receipt: string,
) {
  const c = connection()
  const client = marketplace(c, new PublicKey(policy.program))
  const me = new PublicKey(wallet)
  if (action.kind === "cancel") {
    const buyer = new PublicKey(action.offer.buyer)
    if (!buyer.equals(me)) throw new TradeError("Sign in with the wallet that made this offer.")
    return signAndSend(
      c,
      me,
      [await client.cancelOffer(me, buyer, BigInt(action.offer.nonce))],
      onStage,
      key,
      receipt,
      action.kind,
    )
  }
  const collection = new PublicKey(policy.collection)
  const asset = new PublicKey(
    "listing" in action && action.listing
      ? action.listing.asset
      : "offer" in action
        ? action.offer.asset
        : (action as { asset: string }).asset,
  )
  const coin = { asset, collection }
  const now = Math.floor(Date.now() / 1000)
  const t = await terms(policy, asset.toBase58())
  if (t.paused && action.kind !== "delist")
    throw new TradeError("Trading is paused. Listings and offers can still be withdrawn.")
  if (action.kind !== "offer" && action.kind !== "delist") {
    const royaltyBps = (q: Quote) => (q.royalties?.creators.length ? q.royalties.basisPoints : 0)
    if (shown.feeBps !== t.feeBps || royaltyBps(shown) !== royaltyBps(t)) throw new TermsChanged()
  }
  const royalties: Royalties | null = t.royalties
  const afford = async (lamports: bigint) => {
    if (BigInt(await c.getBalance(me)) < lamports + HEADROOM)
      throw new TradeError(
        "This wallet does not hold enough SOL for the price and the network fee.",
      )
  }
  const liveListing = async (shown: ListingView) => {
    const listing = await client.readListing(asset)
    if (!listing) throw new TradeError("This listing is no longer open.")
    if (
      listing.seller.toBase58() !== shown.seller ||
      (action.kind !== "delist" && listing.price.toString() !== shown.price)
    )
      throw new TradeError("The listing changed while you were looking. Review the new price.")
    return listing
  }

  let instructions: TransactionInstruction[]
  switch (action.kind) {
    case "buy": {
      const listing = await liveListing(action.listing)
      if (listing.expiry.toNumber() <= now) throw new TradeError("This listing has expired.")
      if (t.owner.toBase58() !== action.listing.order)
        throw new TradeError("This listing no longer holds the coin.")
      const price = BigInt(action.listing.price)
      if (BigInt(await c.getBalance(me)) < price)
        throw new TradeError("This wallet does not hold enough SOL for the price.")
      instructions = [await client.buy(me, listing.seller, coin, price, t.treasury, royalties)]
      break
    }
    case "list": {
      if (!t.owner.equals(me)) throw new TradeError("This wallet does not hold the coin.")
      const proceeds = agreedProceeds(action.price, action.minProceeds, t)
      instructions = [await client.list(me, coin, action.price, proceeds, now + action.days * DAY)]
      break
    }
    case "reprice": {
      await liveListing(action.listing)
      const proceeds = agreedProceeds(action.price, action.minProceeds, t)
      instructions = [
        await client.updateListing(me, asset, action.price, proceeds, now + action.days * DAY),
      ]
      break
    }
    case "delist":
      await liveListing(action.listing)
      instructions = [await client.delist(me, new PublicKey(action.listing.seller), coin)]
      break
    case "offer": {
      await afford(action.price)
      // A random nonce names the offer account, so one wallet can hold several offers at once.
      const nonce = new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(
        0,
        true,
      )
      instructions = [
        await client.makeOffer(me, asset, nonce, action.price, now + action.days * DAY),
      ]
      break
    }
    case "accept": {
      const buyer = new PublicKey(action.offer.buyer)
      const nonce = BigInt(action.offer.nonce)
      const offer = await client.readOffer(buyer, nonce)
      if (!offer || offer.price.toString() !== action.offer.price)
        throw new TradeError("This offer is no longer open.")
      if (offer.expiry.toNumber() <= now) throw new TradeError("This offer has expired.")
      const price = BigInt(action.offer.price)
      const proceeds = agreedProceeds(price, action.minProceeds, t)
      instructions = [
        // The coin leaves its listing's escrow and settles against the offer in one transaction.
        ...(action.listing ? [await client.delist(me, me, coin)] : []),
        await client.acceptOffer(me, buyer, coin, nonce, price, proceeds, t.treasury, royalties),
      ]
      break
    }
  }
  return signAndSend(c, me, instructions, onStage, key, receipt, action.kind)
}

const PROGRAM_ERRORS: Record<string, string> = {
  Paused: "Trading is paused. Listings and offers can still be withdrawn.",
  Terms: "This order has expired or its terms are no longer valid.",
  Price:
    "The price changed before your transaction landed. Nothing was paid. Review the new price.",
  Asset: "This coin cannot be traded here: its owner or its collection does not match.",
  Authority: "Only the maker can do this before the order expires.",
  Target: "This offer was made for another coin.",
  Recipient: "A payout account does not match the coin's royalty settings. Nothing was paid.",
  Currency: "This order uses a currency the marketplace no longer accepts.",
}
/** A short reason a person can act on. `cancelled` is true when the wallet prompt was dismissed. */
export function explain(error: unknown): { text: string; cancelled: boolean } {
  if (error instanceof TradeError || error instanceof ExpiredSubmission)
    return { text: error.message, cancelled: false }
  const details = errorDetails(error)
  const text = [details.message, ...details.logs].join("\n")
  if (error instanceof SignatureCancelled)
    return { text: "Signature cancelled. Nothing was sent.", cancelled: true }
  const code = /Error Code: (\w+)/.exec(text)?.[1]
  if (code && PROGRAM_ERRORS[code]) return { text: PROGRAM_ERRORS[code], cancelled: false }
  if (/insufficient (funds|lamports)|Attempt to debit/i.test(text))
    return { text: "This wallet does not hold enough SOL.", cancelled: false }
  if (/already in use/i.test(text))
    return { text: "This coin is already listed. Reload and try again.", cancelled: false }
  if (/blockhash not found|block height exceeded|expired/i.test(text))
    return {
      text: "The transaction expired. Check the order before trying again.",
      cancelled: false,
    }
  return {
    text: "It did not go through: " + (details.message || "unknown error"),
    cancelled: false,
  }
}
