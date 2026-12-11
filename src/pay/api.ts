import type { Cluster } from "../catalog"
import { ReadCache } from "../read-cache"
export type PayConfig = ReturnType<typeof import("../../worker/index").config>
export type PayOffer = Awaited<ReturnType<typeof import("../../worker/quote").quote>>
export type QuoteRequest = { token: string; cluster: Cluster; buyer?: string; requestId?: string }
const config = new ReadCache<PayConfig>(30_000)
export const payConfig = () =>
  config.read("/api/pay/config", () => api<PayConfig>("/api/pay/config"))
export const payQuote = (body: QuoteRequest) => api<PayOffer>("/api/pay/quote", body)

async function api<T>(path: string, body?: QuoteRequest): Promise<T> {
  const response = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  )
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string }
    throw Object.assign(
      new Error(data.error ?? `Could not reach the quote server (HTTP ${response.status}).`),
      { code: data.code },
    )
  }
  return response.json()
}
