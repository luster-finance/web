import bs58 from "bs58"

// Byte layout of a paid-draw quote, shared with contracts (inventory request verifies these 168 bytes through an
// Ed25519 instruction placed right before it). All integers are little endian.
//   [0..8]     'LUSQUOTE'
//   [8..40]    program id
//   [40..72]   buyer (must sign inventory request)
//   [72..104]  payment mint (SOL is the wrapped SOL mint, paid as lamports)
//   [104..112] amount u64 in base units
//   [112..144] recipient wallet (SPL goes to its associated token account)
//   [144..152] expires_at i64, unix seconds
//   [152..168] request id, 16 bytes (also the receipt seed)
export const QUOTE_MAGIC = "LUSQUOTE"
export const QUOTE_LENGTH = 168
export const SOL_MINT = "So11111111111111111111111111111111111111112"

type Key = string | Uint8Array
const key = (value: Key, name: string) => {
  const bytes = value instanceof Uint8Array ? value : bs58.decode(String(value))
  if (bytes.length !== 32) throw new RangeError(`${name} must be a 32-byte public key`)
  return bytes
}

export function encodeQuote({
  programId,
  buyer,
  mint,
  amount,
  recipient,
  expiresAt,
  requestId,
}: {
  programId: Key
  buyer: Key
  mint: Key
  amount: bigint
  recipient: Key
  expiresAt: number
  requestId: Uint8Array
}) {
  const out = new Uint8Array(QUOTE_LENGTH)
  const view = new DataView(out.buffer)
  out.set(new TextEncoder().encode(QUOTE_MAGIC), 0)
  out.set(key(programId, "programId"), 8)
  out.set(key(buyer, "buyer"), 40)
  out.set(key(mint, "mint"), 72)
  const units = BigInt(amount)
  if (units <= 0n || units >= 1n << 64n) throw new RangeError("amount must be a positive u64")
  view.setBigUint64(104, units, true)
  out.set(key(recipient, "recipient"), 112)
  if (!Number.isSafeInteger(expiresAt)) throw new RangeError("expiresAt must be unix seconds")
  view.setBigInt64(144, BigInt(expiresAt), true)
  if (!(requestId instanceof Uint8Array) || requestId.length !== 16)
    throw new RangeError("requestId must be 16 bytes")
  out.set(requestId, 152)
  return out
}

export function decodeQuote(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== QUOTE_LENGTH)
    throw new RangeError("A quote is 168 bytes")
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== QUOTE_MAGIC)
    throw new Error("Not a Luster quote")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const b58 = (from: number) => bs58.encode(bytes.subarray(from, from + 32))
  return {
    programId: b58(8),
    buyer: b58(40),
    mint: b58(72),
    amount: view.getBigUint64(104, true),
    recipient: b58(112),
    expiresAt: Number(view.getBigInt64(144, true)),
    requestId: bytes.slice(152, 168),
  }
}

// Base units to pay `jpy` at `priceJpy` per whole token, rounded up so the shop never receives less.
export function amountFor(jpy: number, priceJpy: number, decimals: number) {
  if (!(priceJpy > 0) || !(jpy > 0)) throw new RangeError("price and ticket must be positive")
  const units = Math.ceil((jpy / priceJpy) * 10 ** decimals)
  if (!Number.isSafeInteger(units)) throw new RangeError("amount is out of range")
  return BigInt(units)
}

// Rounds up at `maxFraction` digits so the shown amount is never less than what the wallet will send,
// and shows every digit when the amount would otherwise round to zero.
export function formatUnits(amount: bigint | string, decimals: number, maxFraction = 6) {
  let units = BigInt(amount)
  const base = 10n ** BigInt(decimals)
  if (decimals > maxFraction && units >= base / 10n ** BigInt(maxFraction)) {
    const step = 10n ** BigInt(decimals - maxFraction)
    units = ((units + step - 1n) / step) * step
  }
  const fraction = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "")
  return (units / base).toLocaleString("en-US") + (fraction ? "." + fraction : "")
}

// Thresholds for the plain-language liquidity check, in US dollars.
export const LIQUIDITY = {
  minReserve: 10_000, // below this, prices are easy to push around
  thinReserve: 250_000,
  thinVolume: 50_000,
  maxShareOfTopPool: 0.01, // the ticket should be a sliver of the deepest pool
  maxDivergence: 0.05, // aggregate price vs Solana DEX price
  bigMove: 15, // 24h change in percent
  minTurnover: 0.02, // a pool must trade at least 2% of its reserve per day to count
  minTrades: 500, // and see at least this many trades in 24h
}

const pct = (value: number) => (Math.round(value * 10) / 10).toString()
const usdShort = (value: number) =>
  value >= 1e9
    ? `${pct(value / 1e9)}B`
    : value >= 1e6
      ? `${pct(value / 1e6)}M`
      : value >= 1e3
        ? `${pct(value / 1e3)}K`
        : String(Math.round(value))

// A pool's reported reserve only counts when people actually trade there. Spam pools on Solana report
// billions of dollars of "reserve" with a fraction of a percent of daily turnover and a handful of trades.
export function realPools<
  T extends { reserveUsd: number; volume24hUsd: number; trades24h: number },
>(pools: T[], limit = 3) {
  const real = pools
    .filter(
      (p) =>
        p.reserveUsd > 0 &&
        p.volume24hUsd >= p.reserveUsd * LIQUIDITY.minTurnover &&
        p.trades24h >= LIQUIDITY.minTrades,
    )
    .sort((a, b) => b.reserveUsd - a.reserveUsd)
  return {
    top: real.slice(0, limit),
    ignored: pools.length - real.length,
    reserveUsd: real.reduce((sum, p) => sum + p.reserveUsd, 0),
    volume24hUsd: real.reduce((sum, p) => sum + p.volume24hUsd, 0),
  }
}

// Turns CoinGecko market and pool numbers into a verdict a first-time user can read.
// level: 'ok' (pay), 'caution' (pay, with a warning) or 'stop' (the server will not sign a quote).
export function assessLiquidity({
  ticketUsd,
  totalReserveUsd,
  volume24hUsd,
  change24h,
  divergence,
  pools,
}: {
  ticketUsd: number
  totalReserveUsd: number
  volume24hUsd: number
  change24h: number
  divergence: number
  pools: { reserveUsd: number }[]
}) {
  const reasons = []
  let level: "ok" | "caution" | "stop" = "ok"

  const top = pools?.[0]
  if (!top || !(totalReserveUsd >= LIQUIDITY.minReserve)) {
    level = "stop"
    reasons.push("There is very little to trade against, so the shown price cannot be trusted.")
  } else if (ticketUsd / top.reserveUsd > LIQUIDITY.maxShareOfTopPool) {
    level = "stop"
    reasons.push("The pools are small for this payment: paying alone would move the price.")
  }
  if (Number.isFinite(divergence) && Math.abs(divergence) > LIQUIDITY.maxDivergence) {
    level = "stop"
    reasons.push(
      `The market price and the Solana DEX price disagree by ${pct(Math.abs(divergence) * 100)}%.`,
    )
  }
  if (level !== "stop") {
    if (totalReserveUsd < LIQUIDITY.thinReserve || volume24hUsd < LIQUIDITY.thinVolume) {
      level = "caution"
      reasons.push(
        `Trading is thin (about $${usdShort(totalReserveUsd)} in pools, about $${usdShort(volume24hUsd ?? 0)} traded in 24h), so the price can jump.`,
      )
    }
    if (Math.abs(change24h ?? 0) > LIQUIDITY.bigMove) {
      level = "caution"
      reasons.push(`The price moved ${pct(change24h)}% in the last 24 hours.`)
    }
  }
  if (level === "ok") {
    reasons.push(
      `Solana pools hold about $${usdShort(totalReserveUsd)} and traded about $${usdShort(volume24hUsd ?? 0)} in 24h. A payment this size barely moves the price.`,
    )
  }
  const title = {
    ok: "Safe to pay with this token",
    caution: "You can pay, but take care",
    stop: "You cannot pay with this token",
  }[level]
  return { level, title, reasons }
}
