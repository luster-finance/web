import { coins, coinOf } from "./catalog.ts"
import { errorDetails } from "./errors"

// Pure rules for the Demo V2 draw (one Metaplex Core NFT per request). Unit tested in tests/nft.test.ts.
export const NFT_TOTAL = 32
export const nftLabel = (serial: number) => "#" + String(serial).padStart(2, "0")

export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
export function fromHex(hex?: string) {
  if (!/^[0-9a-f]{32}$/.test(hex ?? "")) throw new RangeError("A request ID is 16 bytes of hex")
  return Uint8Array.from(hex!.match(/../g)!, (byte) => parseInt(byte, 16))
}

// One intent per press of the draw button. Its request ID survives reloads, rejections and failed sends,
// so a retry of the same intent can never create a second NFT: the receipt PDA is keyed by it.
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

// Inventory account: 8-byte Anchor discriminator, then `available` as a u32 bitmask (bit i = serial i + 1).
export function availableSerials(available: number) {
  const serials = []
  for (let i = 0; i < NFT_TOTAL; i++) if ((available >>> i) & 1) serials.push(i + 1)
  return serials
}

export function summarizeNft(
  inventory: { remaining: number; total: number },
  availableMask: number,
) {
  const left = new Set(availableSerials(availableMask))
  return {
    remaining: inventory.remaining,
    total: inventory.total,
    soldOut: inventory.remaining === 0,
    lineup: coins.map((coin) => {
      let remaining = 0
      for (let n = coin.first; n <= coin.last; n++) if (left.has(n)) remaining++
      return { coin, total: coin.last - coin.first + 1, remaining }
    }),
    available: left,
  }
}

// Checks what readDraw returned against what this page asked for, beyond the checks readDraw already makes.
export function checkDraw<
  T extends {
    asset: string
    recipient: string
    owner: string
    serial: number
    metadata: { attributes: { trait_type: string; value: string | number }[] }
  },
>(
  drawn: T | null,
  {
    recipient,
    asset,
    view,
  }: { recipient: string; asset: string; view?: { available: Set<number> } | null },
) {
  if (!drawn) throw new Error("抽選結果の照合に失敗しました")
  const problems = []
  if (drawn.recipient !== recipient) problems.push("original recipient")
  if (drawn.asset !== asset) problems.push("asset address")
  if (!Number.isInteger(drawn.serial) || drawn.serial < 1 || drawn.serial > NFT_TOTAL)
    problems.push("serial")
  if (view?.available?.has(drawn.serial)) problems.push("inventory still lists this serial")
  const series = drawn.metadata?.attributes?.find((a) => a.trait_type === "Series")?.value
  if (series !== "Demo V2") problems.push("series metadata")
  if (problems.length) throw new Error("抽選結果の照合に失敗しました: " + problems.join(", "))
  return { ...drawn, design: coinOf(drawn.serial), transferred: drawn.owner !== drawn.recipient }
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

// Instruction errors from getSignatureStatuses: { InstructionError: [0, { Custom: 6000 }] }.
export const isSoldOutStatus = (err: unknown) => {
  if (
    !err ||
    typeof err !== "object" ||
    !("InstructionError" in err) ||
    !Array.isArray(err.InstructionError)
  )
    return false
  return err.InstructionError[1]?.Custom === 6000
}

export const nftMessages = {
  soldout:
    "Demo V2 の在庫がなくなり、完売しました。NFT は発行されず、手数料以外の支払いはありません。",
  failed:
    "抽選を完了できませんでした。もう一度引くと、同じ抽選として再試行します（二重に発行されることはありません）。",
  noFunds:
    "ネットワーク手数料と NFT アカウントの作成に使うテストSOLがウォレットにありません。テストSOLを受け取ってから、もう一度お試しください。",
  rejected: "ウォレットで署名がキャンセルされました。もう一度引くと、同じ抽選として再試行します。",
  expired:
    "署名の有効期限が切れたため、まだ発行されていません。もう一度引くと、同じ抽選として再試行します。",
}
