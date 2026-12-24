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

const RETRY_MS = 5_000
const SLOWEST_RETRY_MS = 60_000

/** Reads until there is an answer, with longer and longer waits. `wait` says whether anyone still needs it. */
export async function readUntilKnown<T>({
  read,
  onUnreadable,
  wait,
}: {
  read: () => Promise<T>
  onUnreadable: () => void
  wait: (until: number) => Promise<boolean>
}): Promise<T | undefined> {
  for (let delay = RETRY_MS; ; delay = Math.min(delay * 2, SLOWEST_RETRY_MS)) {
    try {
      return await read()
    } catch (error) {
      onUnreadable()
      const limited = error instanceof NetworkCostRateLimit ? error.retryAt : 0
      if (!(await wait(Math.max(limited, Date.now() + delay)))) return
    }
  }
}

/** A draw next to a fee nobody can read takes no press, like the panel's own button. */
function allowDraw(row: Element | null, allowed: boolean) {
  if (!row?.id) return
  for (const control of document.querySelectorAll<HTMLElement>(`[aria-describedby="${row.id}"]`))
    if (allowed) {
      control.removeAttribute("aria-disabled")
      delete control.dataset.look
    } else {
      control.setAttribute("aria-disabled", "true")
      control.dataset.look = "blocked"
    }
}

export async function mountDrawCost(root: HTMLElement, signal: AbortSignal) {
  const node = root.querySelector<HTMLElement>(".draw-cost-fee")!
  const active = () => !signal.aborted && node.isConnected
  const show = (cost: number | null | undefined) => {
    showDrawFee(node, cost)
    allowDraw(node.closest(".draw-cost"), cost !== null)
  }
  show(cachedNetworkCost()?.cost)
  const value = await readUntilKnown({
    read: () => networkCost(),
    onUnreadable: () => active() && show(null),
    wait: async (until) => active() && (await whenVisibleAfter(until, signal)) && active(),
  })
  if (value && active()) show(value.cost)
  return value
}
