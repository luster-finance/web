import { NetworkCostRateLimit } from "../gacha/network-cost"
import { aboutSol } from "../gacha/purchase-view"
import { setText } from "../i18n/browser"
import { h } from "../ui"
import { cachedNetworkCost, networkCost } from "./draw-balance"

export function showDrawFee(node: HTMLElement, cost: number | null | undefined) {
  if (cost === undefined)
    node.replaceChildren(h("span", { className: "sk", ariaHidden: "true" }, aboutSol(3e6)))
  else setText(node, cost === null ? "—" : aboutSol(cost))
}

function whenVisibleAfter(retryAt: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    function done(visible: boolean) {
      clearTimeout(timer)
      signal.removeEventListener("abort", cancel)
      document.removeEventListener("visibilitychange", visibleAgain)
      resolve(visible)
    }
    const cancel = () => done(false)
    const visibleAgain = () => {
      if (!document.hidden) done(true)
    }
    const wait = () => {
      const remaining = retryAt - Date.now()
      if (remaining > 0) timer = setTimeout(wait, Math.min(remaining, 2 ** 31 - 1))
      else if (document.hidden) document.addEventListener("visibilitychange", visibleAgain)
      else done(true)
    }
    signal.addEventListener("abort", cancel, { once: true })
    wait()
  })
}

export async function mountDrawCost(root: HTMLElement, signal: AbortSignal) {
  const node = root.querySelector<HTMLElement>(".draw-cost-fee")!
  showDrawFee(node, cachedNetworkCost()?.cost)
  const active = () => !signal.aborted && node.isConnected
  const paint = (cost: number | null) => {
    if (active()) showDrawFee(node, cost)
  }
  const read = async () => {
    const value = await networkCost()
    paint(value.cost)
    return value
  }
  try {
    return await read()
  } catch (error) {
    paint(null)
    if (!active()) return
    const retryAt = error instanceof NetworkCostRateLimit ? error.retryAt : Date.now() + 5_000
    if ((await whenVisibleAfter(retryAt, signal)) && active()) return read().catch(() => undefined)
  }
}
