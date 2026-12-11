import { h } from "../ui"
import { openSheet } from "./sheet"

const key = "luster-gacha-guide-v1"
export function seenGuide() {
  try {
    return localStorage.getItem(key) === "seen"
  } catch {
    return false
  }
}
export function guide(draw: () => void) {
  const steps = [
    ["/gacha/pack.webp", "Explore the coins in Demo Edition."],
    [
      "/gacha/still-opening-4x5-3.6s.jpg",
      "Add your own SOL, then draw. Randomness picks your coin.",
    ],
    ["/inventory/v3/images/owl.webp", "Your coin arrives in your wallet."],
  ] as const
  let step = 0
  const remember = () => {
    try {
      localStorage.setItem(key, "seen")
    } catch {}
  }
  const sheet = openSheet("How Luster works", [], remember)
  const render = () => {
    const [src, caption] = steps[step]
    sheet.body.replaceChildren(
      h("p", { className: "guide-steps" }, String(step + 1) + " / " + steps.length),
      h("img", { className: "guide-art", src, alt: "", width: 360, height: 300 }),
      h("h2", {}, caption),
      h(
        "button",
        {
          type: "button",
          className: "btn btn-primary",
          onclick: () => {
            if (step < steps.length - 1) {
              step++
              render()
            } else {
              remember()
              sheet.close()
              draw()
            }
          },
        },
        step === steps.length - 1 ? "Draw one coin · Free" : "Next",
      ),
    )
  }
  sheet.dialog.classList.add("guide-sheet")
  render()
}
