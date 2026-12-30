/** Asks a local Worker for a quote. It has no RPC setting and no settler, so it must refuse. */
export async function quoteCheck(
  worker: { url: string; causes: Set<string> },
  vars: Record<string, unknown> = {},
) {
  const { QUOTE_BUYERS: buyers, QUOTE_REQUEST_ID: requestIds } = vars
  const allow = typeof buyers === "string" && buyers.trim() ? buyers.trim() : undefined
  const buyer =
    !allow || allow === "*" ? "11111111111111111111111111111111" : allow.split(",")[0].trim()
  const causeExpected = allow ? "rpc-setting" : "buyers-setting"
  const status = await fetch(`${worker.url}/api/gacha/status`, {
    // An allow list shows the settler's state only to a listed buyer.
    headers: { "x-draw-buyer": buyer },
    signal: AbortSignal.timeout(15_000),
  })
  const quote = await fetch(`${worker.url}/api/gacha/quote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    // A timed-only version takes 8 random bytes. Versions before it take 16.
    body: JSON.stringify({ buyer, requestId: "0".repeat(requestIds === "timed-only" ? 16 : 32) }),
  })
  const statusBody = (await status.json()) as { state?: string }
  const quoteBody = (await quote.json()) as { state?: string }
  for (let attempt = 0; attempt < 10 && !worker.causes.has(causeExpected); attempt++)
    await Bun.sleep(100)
  const causes = [...worker.causes].filter((cause) => cause !== "settler")
  return {
    status: status.status,
    quote: quote.status,
    causes,
    passed:
      statusBody.state === "unavailable" &&
      quote.status === 503 &&
      quoteBody.state === "unavailable" &&
      causes.length === 1 &&
      causes[0] === causeExpected,
  }
}
