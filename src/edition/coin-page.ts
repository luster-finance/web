import { openCoin } from "./coin-sheet"
export default function coinPage() {
  const root = document.getElementById("coin-page")
  if (root) openCoin(Number(root.dataset.serial), null, undefined, root)
}
