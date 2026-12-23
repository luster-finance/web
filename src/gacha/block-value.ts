// The one place that knows how the draw SDK reports the block value of a draw. The current SDK records none, so
// every check here ends as "unchecked". The SDK that mixes the value in brings `slotHash` and `readEcvrfSlotHash`.
import type { EcvrfDelivery } from "../contracts/idl/sdk/gacha.mts"
import { blockCheck, type BlockAnswer } from "./block-check"

/** Two operators of the same network. Whether they run independently is not known, so no text claims it. */
export const blockValueProviders = [
  "https://api.devnet.solana.com",
  "https://solana-devnet.api.onfinality.io/public",
] as const

export const savedBlockValue = (settlement: EcvrfDelivery): string =>
  "slotHash" in settlement ? String(settlement.slotHash) : ""

/** What each provider returned for the slot of the purchase. Null is no usable answer. */
export type ReadBlockValues = (slot: number) => Promise<readonly [string | null, string | null]>
export const readBlockValues: ReadBlockValues = async () => [null, null]

/** The network keeps the values of about the last 512 slots, a little over 3 minutes. */
const ATTEMPTS = 6
const WAIT_MS = 15_000

/** Asks until both providers agree, at most for about a minute and a half. Null once the page has moved on. */
export async function checkBlockValue(
  { saved, slot }: { saved: string; slot: number },
  {
    read = readBlockValues,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    active,
  }: { read?: ReadBlockValues; sleep?: (ms: number) => Promise<void>; active: () => boolean },
): Promise<BlockAnswer | null> {
  if (!saved) return { kind: "unchecked" }
  for (let attempt = 1; ; attempt++) {
    const answers = await read(slot).catch(() => [null, null] as const)
    // A page the buyer left keeps no answer, so the next visit can still ask.
    if (!active()) return null
    const check = blockCheck(saved, answers)
    if (check.kind !== "unchecked" || attempt === ATTEMPTS) return check
    await sleep(WAIT_MS)
  }
}
