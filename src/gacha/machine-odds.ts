// Odds and values of a pool as its own machine publishes them through the indexer: tier weights, each prize's
// tier and declared value, and the ticket currency. Used whenever the indexer answers. Nothing here reads the
// demo values of ./prizes.ts; a value the machine does not declare is null and the page says it is not set.
//
// A tier with weight w and n prizes left is drawn with probability w/W over the tiers that still hold prizes,
// and each of its prizes with w/(W × n) (luster-finance/contracts client/MACHINES.md). The uniform inventory pool is
// the one-tier case: every coin left is equally likely.
import { designs } from "../inventory/metadata.ts"
import type { Machine } from "../inventory/types"
import { tokens } from "../pay/tokens.ts"
import { demoPrizes, designOf, tiers, type DesignId, type TierId } from "./prizes.ts"

const NATIVE = "11111111111111111111111111111111"
// The machine numbers its four tiers from common (0) to grail (3).
const BY_INDEX: TierId[] = ["common", "scarce", "rare", "grail"]

export interface Currency {
  mint: string
  decimals: number
  symbol: string
}
export interface Range {
  min: number
  max: number
}
export interface MachineOdds {
  left: number
  size: number
  /** False for the uniform pool: its rows group coins by catalog grade, at their true combined probability. */
  weighted: boolean
  /** The currency of declared values, when the pool sets a ticket in a mint whose decimals are known. */
  currency: Currency | null
  /** Mean declared value of the next draw, in base units. Null unless every coin that can be drawn has one. */
  expected: number | null
  tiers: { id: TierId; name: string; left: number; rate: number; declared: Range | null }[]
  designs: Map<DesignId, { left: number; rate: number; declared: Range | null }>
  /** Declared value of one coin in base units, or null. */
  valueOf(serial: number): number | null
}

export function currencyOf(machine: Machine): Currency | null {
  const mint = machine.ticket?.mint
  if (!mint) return null
  const known = tokens.find((t) => t.mint === mint || t.devnet?.mint === mint)
  const decimals = machine.decimals ?? (mint === NATIVE ? 9 : (known?.decimals ?? null))
  if (decimals == null) return null
  return {
    mint,
    decimals,
    symbol: mint === NATIVE ? "SOL" : (known?.symbol ?? `${mint.slice(0, 4)}…`),
  }
}
/** 250000000 lamports → "0.25 SOL". At most four decimals; whole numbers show none. */
export function formatValue(units: number, currency: Currency) {
  const value = units / 10 ** currency.decimals
  const digits = value >= 100 ? 0 : value >= 1 ? 2 : 4
  return `${value.toLocaleString("en-US", { maximumFractionDigits: digits })} ${currency.symbol}`
}
const range = (values: (number | null)[]): Range | null => {
  const set = values.filter((v): v is number => v != null)
  return set.length && set.length === values.length
    ? { min: Math.min(...set), max: Math.max(...set) }
    : null
}

export function machineOdds(machine: Machine, available: Iterable<number>): MachineOdds {
  const live = new Set(available)
  const currency = currencyOf(machine)
  const tierOf = new Map(machine.tiers.map((tier) => [tier.id, tier]))
  const weighted = machine.tiers.some((tier) => /:[0-3]$/.test(tier.id))
  const prizes = machine.prizes.map((prize) => {
    const tier = tierOf.get(prize.tier)
    const index = Number(/:([0-3])$/.exec(prize.tier)?.[1])
    const design = prize.serial == null ? null : designOf(prize.serial)
    const available = prize.available ?? (prize.serial !== null && live.has(prize.serial))
    return {
      serial: prize.serial,
      design: design?.id,
      available,
      // A weighted machine's tier is the prize's own; the uniform pool has one, so rows use the catalog grade.
      row: weighted ? BY_INDEX[index] : design && demoPrizes[design.id].tier,
      declared: currency && prize.declared != null ? Number(prize.declared) : null,
      chance:
        available && tier && tier.denominator && tier.remaining
          ? tier.numerator / (tier.denominator * tier.remaining)
          : 0,
    }
  })
  const drawable = prizes.filter((p) => p.chance > 0)
  const sum = (list: typeof prizes) => list.reduce((n, p) => n + p.chance, 0)
  const bySerial = new Map(prizes.map((p) => [p.serial, p.declared]))
  return {
    left: prizes.filter((p) => p.available).length,
    size: machine.prizes.length,
    weighted,
    currency,
    expected:
      drawable.length && drawable.every((p) => p.declared != null)
        ? drawable.reduce((n, p) => n + p.chance * p.declared!, 0)
        : null,
    tiers: tiers.map((tier) => {
      const inTier = prizes.filter((p) => p.row === tier.id)
      return {
        ...tier,
        left: inTier.filter((p) => p.available).length,
        rate: sum(inTier),
        declared: range(inTier.map((p) => p.declared)),
      }
    }),
    designs: new Map(
      designs.map((design) => {
        const of = prizes.filter((p) => p.design === design.id)
        return [
          design.id,
          {
            left: of.filter((p) => p.available).length,
            rate: sum(of),
            declared: range(of.map((p) => p.declared)),
          },
        ]
      }),
    ),
    valueOf: (serial) => bySerial.get(serial) ?? null,
  }
}
export const formatRange = (declared: Range | null, currency: Currency | null) =>
  !declared || !currency
    ? null
    : declared.min === declared.max
      ? formatValue(declared.min, currency)
      : `${formatValue(declared.min, currency).replace(/ \S+$/, "")}–${formatValue(declared.max, currency)}`
