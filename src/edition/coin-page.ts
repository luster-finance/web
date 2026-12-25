import { openCoin } from "./coin-sheet"
import { mountDrawCost } from "./draw-cost"

export default function coinPage(signal: AbortSignal) {
  const root = document.getElementById("coin-page")
  if (!root) return
  void mountDrawCost(root, signal)
  openCoin(Number(root.dataset.serial), undefined, root, signal)
}
