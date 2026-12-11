import { openDeposit } from "../../src/edition/deposit"
import { stage } from "../../src/edition/machine"
import { openSheet } from "../../src/edition/sheet"
import { h } from "../../src/ui"
import { setReviewBalance } from "./session"

type Actions = { open: () => void; result: () => void; ticket: () => void }
export function reviewDraw(open: () => void, sealed = false) {
  const pack = () => {
    const before = openSheet("Open your pack", [
      stage("sealed", "Your draw is in the queue."),
      h(
        "button",
        {
          className: "btn btn-primary",
          onclick: () => {
            before.close()
            open()
          },
        },
        "Open your pack",
      ),
    ])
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
  if (state === "approval" || state === "sealed") reviewDraw(actions.open, state === "sealed")
  if (state === "opening") actions.open()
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
