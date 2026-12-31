import { solAmount } from "./wallet-balance-display"

type DepositRequirement =
  | { kind: "checking" | "balance-unavailable" | "requirement-unavailable" | "met" }
  | { kind: "short"; amount: string }

/** Undefined is a read in progress. Null is an unsuccessful read. */
export function depositRequirement(
  required: number | undefined,
  balance: number | null | undefined,
): DepositRequirement {
  if (balance === undefined) return { kind: "checking" }
  if (balance === null || !Number.isSafeInteger(balance) || balance < 0)
    return { kind: "balance-unavailable" }
  if (required === undefined || !Number.isSafeInteger(required) || required <= 0)
    return { kind: "requirement-unavailable" }
  if (balance >= required) return { kind: "met" }
  const shortage = required - balance
  return { kind: "short", amount: shortage < 100_000 ? "<0.0001 SOL" : solAmount(shortage) }
}
