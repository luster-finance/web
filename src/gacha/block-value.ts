import { Buffer } from "buffer"

import { Connection, PublicKey } from "@solana/web3.js"
import bs58 from "bs58"

import {
  findEcvrfSlotHash,
  readEcvrfSlotHash,
  type EcvrfDelivery,
  type EcvrfSlotHashCheck,
} from "../contracts/idl/sdk/gacha.mts"
import type { BlockAnswer } from "./block-check"
import { within } from "./deadline"
import type { purchaseRecord, SavedPurchase } from "./purchase-record"

/** Two operators of the same network. Whether they run independently is not known, so no text claims it. */
const providers = {
  solana: "https://api.devnet.solana.com",
  onfinality: "https://solana-devnet.api.onfinality.io/public",
}

/** The value as the page saves and shows it, in the form of every other address and hash. */
const shown = (hex: string) => bs58.encode(Buffer.from(hex, "hex"))
export const savedBlockValue = ({ slotHash }: EcvrfDelivery) => shown(slotHash)

/** Without an answer in this time a request counts as unreadable. */
export const BLOCK_READ_MS = 10_000

/** The account keeps the values of the last 512 blocks, at least 3 minutes. A slot without a block takes no row. */
const KEPT_ROWS = 512
const SLOT_MS = 400

type ReadAccount = Connection["getAccountInfoAndContext"]
const sysvarOwner = new PublicKey("Sysvar1111111111111111111111111111111111111")

/** One provider. Once it has answered for the slot, later rounds use that answer instead of asking again. */
class Provider extends Connection {
  readonly #slot: string
  #answer?: Awaited<ReturnType<ReadAccount>>
  /** The earliest time the value can leave the network, once this provider has returned it. */
  gone = Infinity

  constructor(rpc: string, slot: string) {
    super(rpc, { disableRetryOnRateLimit: true })
    this.#slot = slot
  }

  override async getAccountInfoAndContext(...request: Parameters<ReadAccount>) {
    if (this.#answer) return this.#answer
    // The rows were read at some time after this, so a late answer never makes the value look younger.
    const asked = Date.now()
    const read = await within(BLOCK_READ_MS, super.getAccountInfoAndContext(...request))
    // The SDK reads a reply without the account, or with another owner, as no answer.
    if (!read.value?.owner.equals(sysvarOwner)) return read
    const { status } = findEcvrfSlotHash(read.value.data, this.#slot)
    // A provider that is behind may still get the value, and a malformed reply is no answer.
    if (status !== "pending" && status !== "malformed") this.#answer = read
    if (status === "found") {
      let newer = 0
      while (read.value.data.readBigUInt64LE(8 + newer * 40) !== BigInt(this.#slot)) newer++
      this.gone = asked + (KEPT_ROWS - newer - 1) * SLOT_MS
    }
    return read
  }
}

/**
 * One round: asks the providers that have not answered yet, one request each, and compares the answers.
 * `gone` is when the value can leave the network, if a provider has returned it.
 */
export type ReadBlockValue = () => Promise<EcvrfSlotHashCheck & { gone?: number }>
/** `saved` is what the page saved with the draw. */
function blockValueReader(slot: number, saved: string): ReadBlockValue {
  const sources = Object.entries(providers).map(([name, rpc]) => ({
    name,
    connection: new Provider(rpc, String(slot)),
  }))
  const recorded = Buffer.from(bs58.decode(saved)).toString("hex")
  return async () => {
    const check = await readEcvrfSlotHash(sources, String(slot), recorded)
    return { ...check, gone: Math.min(...sources.map(({ connection }) => connection.gone)) }
  }
}

function answer({ status, sources }: EcvrfSlotHashCheck): BlockAnswer {
  if (status === "found") return { kind: "matched" }
  if (status !== "mismatch") return { kind: "unchecked" }
  const [first] = sources
  return { kind: "mismatched", value: first?.status === "found" ? shown(first.slotHash) : null }
}

const ATTEMPTS = 6
const WAIT_MS = 15_000

/**
 * Asks until both providers have answered or the value has left the network, at most for about two and a half minutes.
 * Null once the page has moved on.
 */
export async function checkBlockValue(
  { saved, slot }: { saved: string; slot: number },
  {
    read = blockValueReader(slot, saved),
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    active,
  }: { read?: ReadBlockValue; sleep?: (ms: number) => Promise<void>; active: () => boolean },
): Promise<BlockAnswer | null> {
  for (let attempt = 1; ; attempt++) {
    const check = await read()
    // A page the buyer left keeps no answer, so the next visit can still ask.
    if (!active()) return null
    const result = answer(check)
    // Two answers that disagree stay that way, and no provider can confirm a value that has expired.
    const over =
      check.status === "conflict" || check.sources.some(({ status }) => status === "expired")
    if (result.kind !== "unchecked" || over || attempt === ATTEMPTS) return result
    if (Date.now() + WAIT_MS > (check.gone ?? Infinity)) return result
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
