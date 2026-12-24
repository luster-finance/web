// Shows the opening of each tier again and again, with sound, on /?review=fanfare&tier=<tier>.
import { packSpeaker } from "../../src/edition/pack-opening/audio-context"
import { presentPackReveal, type PackReveal } from "../../src/edition/pack-reveal"
import { purchaseResultCard } from "../../src/edition/purchase-result"
import { tiers, type TierId } from "../../src/gacha/prizes"
import { h } from "../../src/ui"
import { sample } from "../pr-preview/purchase-source"
import { fixtureWallet } from "./data"

const serials: Record<TierId, number> = { common: 35, scarce: 10, rare: 15, grail: 55 }
const rising = [...tiers].reverse()

export function installFanfareReview() {
  document.documentElement.classList.add("fanfare-review")
  const asked = new URLSearchParams(location.search).get("tier")
  let tier: TierId = tiers.find(({ id }) => id === asked)?.id ?? "common"
  let reveal: PackReveal | undefined
  let shown = 0

  const choices = rising.map(({ id, name }) =>
    h("button", { type: "button", onclick: () => choose(id), dataset: { tier: id } }, name),
  )
  const again = h(
    "button",
    { type: "button", className: "again", onclick: () => play() },
    "もう一度",
  )
  const bar = h(
    "div",
    { className: "fanfare-bar", role: "group", ariaLabel: "見る等級" },
    choices,
    again,
  )
  const gate = h(
    "dialog",
    { className: "fanfare-gate", ariaLabel: "当選の演出" },
    h("p", {}, "等級を選んで「はじめる」を押すと、音が出ます。"),
    h("button", { type: "button", className: "start", onclick: () => play() }, "はじめる"),
  )

  function mark() {
    for (const choice of choices) choice.ariaPressed = String(choice.dataset.tier === tier)
    again.hidden = gate.open
  }
  function choose(next: TierId) {
    tier = next
    const url = new URL(location.href)
    url.searchParams.set("tier", tier)
    history.replaceState(history.state, "", url)
    if (gate.open) mark()
    else play()
  }
  /** The browser lets a page make a sound only from a press, and every way to get here is one. */
  function play() {
    const turn = ++shown
    const speaker = packSpeaker()
    speaker.activate()
    gate.close()
    mark()
    reveal?.dispose()
    const result = { ...sample, serial: serials[tier], buyer: fixtureWallet }
    reveal = presentPackReveal(
      {
        id: `fanfare-${String(turn)}`,
        result: Promise.resolve({
          tier,
          renderCard: () => purchaseResultCard(result, { kind: "matched" }, () => play()),
        }),
      },
      {
        speaker,
        isCurrent: () => turn === shown,
        onOpeningDone() {},
        onResultClose: () => rest(),
      },
    )
  }
  function rest() {
    gate.showModal()
    mark()
  }

  // Only what lies in the topmost dialog can be pressed.
  new MutationObserver(() => {
    const top = [...document.querySelectorAll("dialog:modal:not([data-closing])")].at(-1)
    if (top && bar.parentElement !== top) top.append(bar)
  }).observe(document.body, { childList: true, subtree: true, attributeFilter: ["open"] })
  gate.addEventListener("cancel", (event) => event.preventDefault())
  document.body.append(gate)
  rest()
}
