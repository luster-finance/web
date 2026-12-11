import { h } from "../ui"
import { freeDrawLabel } from "./draw-label"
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
    ["/gacha/pack.webp", "/gacha/still-opening-9x16-0.6s.jpg", "Pick a pack."],
    [
      "/gacha/still-opening-4x5-3.6s.jpg",
      "/gacha/still-opening-9x16-3.6s.jpg",
      "Add your own SOL, then draw. Randomness picks your coin.",
    ],
    ["/gacha/guide-reveal.webp", null, "Your coin arrives in your wallet."],
  ] as const
  let step = 0
  const remember = () => {
    try {
      localStorage.setItem(key, "seen")
    } catch {}
  }
  const sheet = openSheet("How Luster works", [], remember)
  const render = () => {
    const [src, mobile, caption] = steps[step]
    sheet.body.replaceChildren(
      h(
        "ol",
        { className: "guide-steps", ariaLabel: "Step" },
        steps.map((_, i) =>
          h(
            "li",
            { ariaCurrent: i === step ? "step" : undefined },
            h("span", { className: "sr-only" }, String(i + 1)),
          ),
        ),
      ),
      h(
        "picture",
        { className: "guide-art" },
        mobile ? h("source", { media: "(max-width: 767px)", srcset: mobile }) : null,
        h("img", { src, alt: "", width: 360, height: 450 }),
      ),
      h("h2", {}, caption),
      h(
        "button",
        {
          type: "button",
          className: step === steps.length - 1 ? "btn btn-primary" : "btn btn-secondary guide-next",
          ariaLabel: step === steps.length - 1 ? undefined : "Next",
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
        step === steps.length - 1 ? freeDrawLabel() : "→",
      ),
    )
  }
  sheet.dialog.classList.add("guide-sheet")
  render()
}
