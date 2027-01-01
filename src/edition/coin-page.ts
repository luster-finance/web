import { openCoin } from "./coin-sheet"

export default function coinPage(signal: AbortSignal) {
  const root = document.getElementById("coin-page")
  if (!root) return
  openCoin(Number(root.dataset.serial), { root, signal })
}
