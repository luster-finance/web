import { Buffer } from "buffer"

import { Connection } from "@solana/web3.js"
import bs58 from "bs58"

import {
  readEcvrfSlotHash,
  type EcvrfDelivery,
  type EcvrfSlotHashCheck,
} from "../contracts/idl/sdk/gacha.mts"
import type { BlockAnswer } from "./block-check"
import { NoAnswer, within } from "./deadline"
import type { purchaseRecord, SavedPurchase } from "./purchase-record"

/** Two operators of the same network. Whether they run independently is not known, so no text claims it. */
const providers = {
  solana: "https://api.devnet.solana.com",
  onfinality: "https://solana-devnet.api.onfinality.io/public",
}

/** The value as the page saves and shows it, in the form of every other address and hash. */
const shown = (hex: string) => bs58.encode(Buffer.from(hex, "hex"))
export const savedBlockValue = ({ slotHash }: EcvrfDelivery) => shown(slotHash)

/** Asks both providers once. `saved` is what the page saved with the draw. */
export type ReadBlockValue = (slot: number, saved: string) => Promise<EcvrfSlotHashCheck>
const readBlockValue: ReadBlockValue = (slot, saved) =>
  readEcvrfSlotHash(
    Object.entries(providers).map(([name, rpc]) => ({
      name,
      connection: new Connection(rpc, { disableRetryOnRateLimit: true }),
    })),
    String(slot),
    Buffer.from(bs58.decode(saved)).toString("hex"),
  )

function answer({ status, sources }: EcvrfSlotHashCheck): BlockAnswer {
  if (status === "found") return { kind: "matched" }
  if (status !== "mismatch") return { kind: "unchecked" }
  const [first] = sources
  return { kind: "mismatched", value: first?.status === "found" ? shown(first.slotHash) : null }
}

/** The network keeps the values of about the last 512 slots, a little over 3 minutes. */
const ATTEMPTS = 6
const WAIT_MS = 15_000
/** Both providers are asked at once, one request each. Without an answer the attempt counts as unreadable. */
export const BLOCK_READ_MS = 10_000

/**
 * Asks until both providers agree or both have dropped the value, at most for about two and a half minutes. Null once
 * the page has moved on.
 */
export async function checkBlockValue(
  { saved, slot }: { saved: string; slot: number },
  {
    read = readBlockValue,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    active,
  }: { read?: ReadBlockValue; sleep?: (ms: number) => Promise<void>; active: () => boolean },
): Promise<BlockAnswer | null> {
  for (let attempt = 1; ; attempt++) {
    const check = await within(BLOCK_READ_MS, read(slot, saved)).catch((error: unknown) => {
      if (error instanceof NoAnswer) return { status: "unreadable" as const, sources: [] }
      throw error
    })
    // A page the buyer left keeps no answer, so the next visit can still ask.
    if (!active()) return null
    const result = answer(check)
    if (result.kind !== "unchecked" || check.status === "expired" || attempt === ATTEMPTS)
      return result
    await sleep(WAIT_MS)
  }
}

/** Continues proof for this purchase without re-reading or replacing a saved answer. */
export async function checkSavedBlockValue(
  result: SavedPurchase,
  record: ReturnType<typeof purchaseRecord>,
  options: Parameters<typeof checkBlockValue>[1],
): Promise<BlockAnswer | null> {
  const { ticket, buyer, blockValue, slot } = result
  const saved = () =>
    record.read().results.find((entry) => entry.ticket === ticket && entry.buyer === buyer)?.check
  const previous = saved() ?? result.check
  if (previous) {
    result.check = previous
    return previous
  }
  const answer = await checkBlockValue({ saved: blockValue, slot }, options)
  if (!answer) return null
  const finished = saved() ?? result.check
  // The result may only fit when the buyer sees it and the open record is removed.
  result.check = finished ?? answer
  if (finished) return finished
  // The buyer sees the answer at once. Saving it can wait for another tab.
  record.check(ticket, answer).catch((error: unknown) => reportError(error))
  return answer
}
