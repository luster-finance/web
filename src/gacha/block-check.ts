/** How the block value a draw used compares with what two network providers report for the same slot. */
export type BlockCheck =
  | { kind: "checking" }
  | { kind: "matched" }
  | { kind: "unchecked" }
  | { kind: "mismatched"; value: string }

/**
 * `null` is a provider without an answer: unreachable, expired, or never asked on this device. Only two equal
 * answers can confirm or contradict the saved value; anything less leaves it unchecked.
 */
export function blockCheck(
  saved: string,
  [first, second]: readonly [string | null, string | null],
): BlockCheck {
  if (first === null || first !== second) return { kind: "unchecked" }
  return first === saved ? { kind: "matched" } : { kind: "mismatched", value: first }
}
