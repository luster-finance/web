import { errorDetails } from "../errors"

export const nftLabel = (serial: number) => "#" + String(serial).padStart(2, "0")

export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
export function fromHex(hex?: string) {
  if (!/^[0-9a-f]{32}$/.test(hex ?? "")) throw new RangeError("A request ID is 16 bytes of hex")
  return Uint8Array.from(hex!.match(/../g)!, (byte) => parseInt(byte, 16))
}

// One intent per press of the draw button. Its request ID survives reloads, rejections and failed sends,
// so a retry of the same intent can never request another coin: the receipt PDA is keyed by it.
export type Intent = {
  requestId: string
  at: number
  sig?: string
  lastValidBlockHeight?: number
  token?: string
  ticketJpy?: number
}
export function ensureIntent(
  store: { intent?: Intent },
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array,
  now = Date.now(),
): Intent {
  if (store.intent) return store.intent
  store.intent = { requestId: toHex(random(new Uint8Array(16))), at: now }
  return store.intent
}

export function classifyNftError(value: unknown) {
  const error = errorDetails(value)
  const text = [error.message, ...error.logs].join("\n")
  if (/SoldOut|custom program error: 0x1770|"Custom":\s*6000/i.test(text)) return "soldout"
  if (/already in use/i.test(text)) return "alreadyDrawn"
  if (/prior credit|insufficient (funds|lamports)/i.test(text)) return "noFunds"
  if (/reject|denied|cancel/i.test(text) || error?.code === 4001) return "rejected"
  return null
}
