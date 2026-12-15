import { asset } from "../../src/inventory/v3"
import { config, json } from "../../worker/index"
import { quote } from "../../worker/quote"
import { activityFixture, activityStates } from "./coin-activity"
import { available, fixtureWallet, pool, recent, sample, states } from "./data"
import { packStates } from "./pack"

export async function designRequest(
  request: Request,
  { includeActivityScenarios = true } = {},
): Promise<Response | null> {
  const url = new URL(request.url),
    path = url.pathname
  if (path === "/design-review")
    return new Response(
      `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Luster · Design review</title><style>body{max-width:38rem;margin:auto;padding:24px;background:#f6f4eb;color:#201e19;font:16px/1.6 system-ui}a{color:inherit;display:block;padding:8px}li{margin:5px 0}h1{font-family:Georgia,serif}</style><h1>Design review</h1><p>隔離した表示例です。ウォレット接続・署名・送金は発生しません。各リンクはPC・スマホ共通です。</p><ul>${[...packStates, ...states].map(([s, href]) => `<li><a href="${href}">${s}</a></li>`).join("")}</ul><h2>Coin Activity</h2><ul>${activityStates.map(([label, serial]) => `<li>${label}<a href="/coins/${serial}?activity=1&amp;lang=en">English</a><a href="/coins/${serial}?activity=1&amp;lang=ja">日本語</a></li>`).join("")}</ul></html>`,
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
    )
  if (!path.startsWith("/api/")) return null
  const index = {
    indexedAt: Date.now(),
    indexedSlot: 1,
    ageMs: 0,
    backlog: 0,
    pending: 0,
    pool: { availableSerials: available, pending: 0 },
  }
  const item = {
    ...asset(sample.serial),
    id: sample.asset,
    minted: true,
    indexed: true,
    inEscrow: false,
    owner: fixtureWallet,
  }
  if (path === "/api/design-rpc") {
    const { id, method } = (await request.json()) as { id: number; method: string }
    const context = { slot: 1 }
    const readings: Record<string, unknown> = {
      getGenesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
      getBalance: { context, value: Number(url.searchParams.get("lamports")) || 0 },
      getAccountInfo: { context, value: null },
      getTokenAccountBalance: {
        context,
        value: { amount: "0", decimals: 6, uiAmount: 0, uiAmountString: "0" },
      },
    }
    return json(
      Object.hasOwn(readings, method)
        ? { jsonrpc: "2.0", id, result: readings[method] }
        : { jsonrpc: "2.0", id, error: { code: -32601, message: "Design review is read-only" } },
    )
  }
  if (path === "/api/v3/inventory")
    return json({
      pool,
      index,
      counts: { size: 100, minted: 100, indexed: 100, inEscrow: available.length, claimed: 1 },
      items: [item],
      total: 1,
      pages: 1,
      page: 1,
    })
  if (path === "/api/v3/refresh") return json({ result: { skipped: "design-review" }, index })
  if (path.startsWith("/api/v3/assets/")) {
    const n = Number(path.split("/").pop())
    if (!Number.isInteger(n) || n < 1 || n > 100) return json({ error: "Not found" }, 404)
    const activity = includeActivityScenarios ? activityFixture(n) : undefined
    if (activity) {
      if (n === 58) return json({ error: "Design review: index unavailable" }, 503)
      if (n === 59) await new Promise((resolve) => setTimeout(resolve, 8_000))
      return json({
        pool,
        index,
        asset: {
          ...asset(n),
          id: activity.asset,
          minted: true,
          indexed: true,
          inEscrow: n === 52,
          owner: n === 52 ? pool : fixtureWallet,
        },
        history: activity.history,
        reviewTrades: activity.reviewTrades,
      })
    }
    return json({
      pool,
      index,
      asset:
        n === sample.serial
          ? item
          : { ...asset(n), minted: true, indexed: true, inEscrow: true, owner: pool },
      history: [],
    })
  }
  if (path === "/api/v3/events") return json({ items: recent(), pages: 1 })
  if (path === "/api/pay/config")
    return json({ ...config({ COINGECKO_PLAN: "mock" }), problems: [] })
  if (path === "/api/pay/quote") {
    const referer = request.headers.get("referer")
    if (referer && new URL(referer).searchParams.get("review") === "quote-error")
      return new Response(null, { headers: { "content-type": "application/json" } })
    const { token, cluster } = (await request.json()) as { token: string; cluster: string }
    return json(await quote({ COINGECKO_PLAN: "mock" }, { token, cluster }))
  }
  return json({ error: "Unavailable in read-only design review" }, 404)
}
