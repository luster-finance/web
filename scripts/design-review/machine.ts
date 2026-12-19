import { openDeposit } from "../../src/edition/deposit"
import { openSheet } from "../../src/edition/sheet"
import { showOperationFailure } from "../../src/operation-notice"
import { showToast } from "../../src/toast"
import { h, short } from "../../src/ui"
import { fixtureWallet } from "./data"
import { setReviewBalance } from "./session"

type Actions = { draw: (sealed: boolean) => void; open: () => Promise<void>; result: () => void }
// Only this isolated build simulates the time between approval and a confirmed receipt. As in a real draw, the
// pending state shows only inside the draw button.
const pendingKey = "luster-design-pending"
let waitingForReceipt = false
export function reviewDraw(
  sealed: boolean,
  status: (text: string | null) => void,
  open: () => Promise<void>,
) {
  if (waitingForReceipt) return
  const pack = () => {
    waitingForReceipt = true
    sessionStorage.setItem(pendingKey, location.href)
    status("Sealing your draw in the queue…")
    // Hold the approved receipt until the reload test reaches the resumed document.
    if (!sealed && new URLSearchParams(location.search).get("review") === "pending-reload") return
    void open()
    history.replaceState({ ...history.state, designReceiptConfirmed: true }, "")
    waitingForReceipt = false
    sessionStorage.removeItem(pendingKey)
  }
  if (sealed) return pack()
  let approved = false
  status("Confirm in your wallet…")
  const approval = openSheet(
    "Simulated wallet approval",
    [
      h("h2", {}, "Simulated wallet approval"),
      h("p", {}, "Design review · No transaction is sent."),
      h(
        "button",
        {
          className: "btn btn-primary",
          onclick: () => {
            approved = true
            approval.close()
            pack()
          },
        },
        "Approve",
      ),
      h("button", { className: "btn btn-secondary", onclick: () => approval.close() }, "Cancel"),
    ],
    {
      onClose() {
        if (!approved) status(null)
      },
    },
  )
}
export function startReview(actions: Actions) {
  const state = new URLSearchParams(location.search).get("review")
  const navigation = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined
  if (navigation?.type === "reload") {
    if (sessionStorage.getItem(pendingKey) === location.href) return actions.draw(true)
    if ((state === "approval" || state === "sealed") && history.state?.designReceiptConfirmed)
      return
  }
  if (state === "approval" || state === "sealed") actions.draw(state === "sealed")
  if (state?.startsWith("pack-") || state === "opening" || state === "opening-alt") {
    if (state === "pack-measure")
      void import("./pack-measure").then(({ installPackMeasurement }) => {
        installPackMeasurement()
        void actions.open()
      })
    else void actions.open()
  }
  if (state === "notices") {
    document.querySelector("main")?.prepend(
      h(
        "button",
        {
          type: "button",
          className: "btn btn-secondary",
          onclick: () => {
            showOperationFailure("login")
            showToast({
              kind: "info",
              title: "A longer example notification to review truncation on narrow screens",
              detail:
                "This simulated notice demonstrates reading time and the order of notifications.",
            })
            showOperationFailure("draw")
            showToast({ kind: "success", title: "Address copied", detail: short(fixtureWallet) })
          },
        },
        "Show sample notifications",
      ),
    )
  }
  if (state === "result") actions.result()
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
