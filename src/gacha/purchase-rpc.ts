import { NoAnswer } from "./deadline"

const CONDITION_RETRY_MS = [2_000]
export const PREPARATION_RETRY_MS = [2_000, 10_500]

/** Preserve the HTTP status and Retry-After before the SDK discards them. */
export class RpcRateLimit extends Error {
  constructor(readonly retryAfter: string | null) {
    super("The RPC returned HTTP 429")
  }
}

export async function fetchRpc(...args: Parameters<typeof fetch>) {
  const response = await fetch(...args)
  if (response.status === 429) {
    void response.body?.cancel().catch(() => {})
    throw new RpcRateLimit(response.headers.get("retry-after"))
  }
  return response
}

export function retryDelay(header: string | null) {
  const value = header?.trim() ?? ""
  if (/^\d+$/.test(value)) return Number(value) * 1_000
  const date = /^[a-z]{3}/i.test(value) ? Date.parse(value) : NaN
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

export type PurchaseRpcRead = {
  signal: AbortSignal
  read: <T>(run: () => Promise<T>) => Promise<T>
}

/** Retry only the scoped reads, within the phase's original deadline. */
export async function beforeSigning<T>(
  ms: number,
  page: AbortSignal,
  run: (preparation: PurchaseRpcRead & { check: () => void }) => Promise<T>,
  fallback = CONDITION_RETRY_MS,
): Promise<T> {
  const deadline = performance.now() + ms
  page.throwIfAborted()
  const controller = new AbortController()
  const { signal } = controller
  const noAnswer = new NoAnswer(`No answer in ${ms} ms`)
  let limited: RpcRateLimit | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  function check() {
    page.throwIfAborted()
    signal.throwIfAborted()
    if (performance.now() >= deadline) throw limited ?? noAnswer
  }

  async function read<Value>(readOnce: () => Promise<Value>) {
    let firstLimit: number | undefined
    for (let attempt = 0; ; attempt++) {
      check()
      let value: Value
      try {
        value = await readOnce()
      } catch (error) {
        if (!(error instanceof RpcRateLimit)) {
          if (!signal.aborted) limited = undefined
          throw error
        }
        limited = error
        check()
        const now = performance.now()
        firstLimit ??= now
        const backoff = fallback[attempt]
        const header = retryDelay(error.retryAfter)
        if (backoff === undefined || (attempt > 0 && header !== undefined)) throw error
        // The fallback times are measured from the first 429, not from each retry.
        const delay = header ?? Math.max(0, firstLimit + backoff - now)
        if (delay >= deadline - now) throw error
        await new Promise<void>((resolve) => (retry = setTimeout(resolve, delay)))
        continue
      }
      check()
      limited = undefined
      return value
    }
  }

  const left = () => controller.abort(page.reason)
  page.addEventListener("abort", left, { once: true })
  const timer = setTimeout(() => controller.abort(limited ?? noAnswer), ms)
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  })
  try {
    check()
    const result = await Promise.race([stopped, run({ signal, check, read })])
    check()
    return result
  } catch (error) {
    page.throwIfAborted()
    // Some web3.js methods turn the transport error into a string.
    throw limited ?? error
  } finally {
    clearTimeout(timer)
    clearTimeout(retry)
    page.removeEventListener("abort", left)
  }
}
