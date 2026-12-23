/** How the block value a draw used compares with what two network providers report for the same slot. */
export type BlockAnswer =
  | { kind: "matched" }
  /** Not confirmed and not contradicted: a provider without an answer, or two that disagree. */
  | { kind: "unchecked" }
  /** `value` is what both providers report instead. Null when both say the slot has no value. */
  | { kind: "mismatched"; value: string | null }
export type BlockCheck = { kind: "checking" } | BlockAnswer
