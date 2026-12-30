import { openDeposit } from "../../src/edition/deposit"
import { showOperationFailure } from "../../src/operation-notice"
import { showToast } from "../../src/toast"
import { h, short } from "../../src/ui"
import { fixtureWallet } from "./data"
import { setReviewBalance } from "./session"

/** The review states that open something by themselves. The purchase states are in ../pr-preview/purchase-source. */
export function startReview() {
  const state = new URLSearchParams(location.search).get("review")
  if (state === "pack-measure")
    void import("./pack-measure").then(({ installPackMeasurement }) => installPackMeasurement())
  if (state === "fanfare")
    void import("./fanfare").then(({ installFanfareReview }) => installFanfareReview())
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
            showOperationFailure("logout")
            showToast({ kind: "success", title: "Address copied", detail: short(fixtureWallet) })
          },
        },
        "Show sample notifications",
      ),
    )
  }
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
