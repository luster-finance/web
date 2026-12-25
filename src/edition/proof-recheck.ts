import type { verifySavedProof } from "../gacha/purchase-evidence"

export type ProofStatus = Awaited<ReturnType<typeof verifySavedProof>> | "checking"

export function watchDrawProof(
  proof: Pick<HTMLDetailsElement, "open" | "addEventListener">,
  checkProof: () => ReturnType<typeof verifySavedProof>,
  show: (status: ProofStatus) => void,
) {
  let status: ProofStatus | undefined
  proof.addEventListener("toggle", () => {
    if (!proof.open || (status !== undefined && status !== "unavailable")) return
    const retrying = status === "unavailable"
    status = "checking"
    if (retrying) show(status)
    void checkProof()
      .catch(() => "unavailable" as const)
      .then((next) => {
        status = next
        show(next)
      })
  })
}
