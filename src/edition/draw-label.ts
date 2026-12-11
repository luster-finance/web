import { h } from "../ui"

export function freeDrawLabel(again = false) {
  return [
    h("span", {}, again ? "Draw again" : "Draw"),
    " ",
    h("span", { className: "draw-price" }, "Free"),
  ]
}
