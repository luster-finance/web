import { NoAnswer } from "./deadline"

const DEFAULT_RETRY_MS = 2_000

/** SDKや応答のデコーダーが捨てる前に、HTTP 429とRetry-Afterを取り出す。 */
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

function retryDelay(header: string | null) {
  const value = header?.trim() ?? ""
  if (/^\d+$/.test(value)) return Number(value) * 1_000
  const date = /^[a-z]{3}/i.test(value) ? Date.parse(value) : NaN
  return Number.isNaN(date) ? DEFAULT_RETRY_MS : Math.max(0, date - Date.now())
}

export type PurchaseRpcRead = {
  signal: AbortSignal
  read: <T>(run: () => Promise<T>) => Promise<T>
}

/** 元の期限の範囲内で、各RPC読み取りを1回だけ再試行できる。 */
export async function beforeSigning<T>(
  ms: number,
  page: AbortSignal,
  run: (preparation: PurchaseRpcRead & { check: () => void }) => Promise<T>,
): Promise<T> {
  const deadline = performance.now() + ms
  const timeout = new AbortController()
  const signal = AbortSignal.any([page, timeout.signal])
  const noAnswer = new NoAnswer(`No answer in ${ms} ms`)
  let limited: RpcRateLimit | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  function check() {
    signal.throwIfAborted()
    if (performance.now() >= deadline) throw limited ?? noAnswer
  }

  async function read<Value>(readOnce: () => Promise<Value>) {
    check()
    try {
      return await readOnce()
    } catch (error) {
      if (!(error instanceof RpcRateLimit)) throw error
      limited = error
      check()
      const delay = retryDelay(error.retryAfter)
      if (delay >= deadline - performance.now()) throw error
      await new Promise<void>((resolve) => (retry = setTimeout(resolve, delay)))
      check()
      const value = await readOnce().catch((error: unknown) => {
        if (!(error instanceof RpcRateLimit)) limited = undefined
        throw error
      })
      check()
      limited = undefined
      return value
    }
  }

  const timer = setTimeout(() => timeout.abort(limited ?? noAnswer), ms)
  const stop = Promise.withResolvers<never>()
  const stopped = () => stop.reject(signal.reason)
  signal.addEventListener("abort", stopped, { once: true })
  try {
    check()
    const result = await Promise.race([stop.promise, run({ signal, check, read })])
    check()
    return result
  } catch (error) {
    page.throwIfAborted()
    // web3.jsの一部のメソッドは元のエラーを文字列に変える。
    throw limited ?? error
  } finally {
    clearTimeout(timer)
    clearTimeout(retry)
    signal.removeEventListener("abort", stopped)
  }
}
