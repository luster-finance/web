import { openDeposit } from "../../src/edition/deposit"
import { stage } from "../../src/edition/machine"
import { openSheet } from "../../src/edition/sheet"
import { h } from "../../src/ui"
import { setReviewBalance } from "./session"

type Actions = { open: () => Promise<void>; result: () => void; ticket: () => void }
// Only this isolated build simulates the time between approval and a confirmed receipt.
const pendingKey = "luster-design-pending"
let waitingForReceipt = false
export function reviewDraw(open: () => Promise<void>, sealed = false) {
  if (waitingForReceipt) return
  const pack = () => {
    waitingForReceipt = true
    sessionStorage.setItem(pendingKey, location.href)
    const waiting = openSheet("Open your pack", stage("sealed", "Your draw is in the queue."))
    setTimeout(async () => {
      waiting.close()
      await open()
      history.replaceState({ ...history.state, designReceiptConfirmed: true }, "")
      waitingForReceipt = false
      sessionStorage.removeItem(pendingKey)
    }, 1200)
  }
  if (sealed) return pack()
  const approval = openSheet("Simulated wallet approval", [
    h("h2", {}, "Simulated wallet approval"),
    h("p", {}, "Design review · No transaction is sent."),
    h(
      "button",
      {
        className: "btn btn-primary",
        onclick: () => {
          approval.close()
          pack()
        },
      },
      "Approve",
    ),
    h("button", { className: "btn btn-secondary", onclick: () => approval.close() }, "Cancel"),
  ])
}
export function startReview(actions: Actions) {
  const state = new URLSearchParams(location.search).get("review")
  const navigation = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined
  if (navigation?.type === "reload") {
    if (sessionStorage.getItem(pendingKey) === location.href) return reviewDraw(actions.open, true)
    if ((state === "approval" || state === "sealed") && history.state?.designReceiptConfirmed)
      return
  }
  if (state === "approval" || state === "sealed") reviewDraw(actions.open, state === "sealed")
  if (state === "opening") void actions.open()
  if (state === "result") actions.result()
  if (state === "ticket") actions.ticket()
  if (state === "deposit" || state === "arrival") {
    openDeposit()
    if (state === "arrival") {
      const button = h(
        "button",
        {
          className: "btn btn-secondary",
          onclick: () => {
            setReviewBalance(420000000)
            button.disabled = true
          },
        },
        "Simulate +0.42 SOL",
      )
      document.querySelector("dialog[open] .sheet-body")?.append(button)
    }
  }
}
