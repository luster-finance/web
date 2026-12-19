import { h } from "../../src/ui"

export function mountLivePaid(
  _cluster: unknown,
  { machine, mine }: { machine: HTMLElement; mine: HTMLElement },
) {
  machine.replaceChildren(
    h("p", { role: "status" }, "Payment and quotes are unavailable in this read-only preview."),
  )
  mine.closest("details")?.setAttribute("hidden", "")
  return () => {}
}
