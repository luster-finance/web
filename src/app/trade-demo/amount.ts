const LAMPORTS_PER_SOL = 1_000_000_000n
const MAX_U64 = (1n << 64n) - 1n

/** "0.25" → 250000000n. Null when the text is not a positive SOL amount with at most nine decimals. */
export function parseSol(text: string): bigint | null {
  const match = /^0*(\d{0,11})(?:\.(\d{0,9}))?$/.exec(text.trim())
  if (!match || (!match[1] && !match[2])) return null
  const lamports =
    BigInt(match[1] || "0") * LAMPORTS_PER_SOL + BigInt((match[2] ?? "").padEnd(9, "0"))
  return lamports > 0n && lamports <= MAX_U64 ? lamports : null
}

/** 250000000n → "0.25". Exact: trailing zeros are dropped, nothing is rounded. */
export function sol(lamports: bigint | string): string {
  const value = BigInt(lamports)
  const whole = (value / LAMPORTS_PER_SOL).toLocaleString("en-US")
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : whole
}
