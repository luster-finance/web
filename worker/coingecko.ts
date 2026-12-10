import type { PayEnv } from "./env"
type Market = Record<
  string,
  { jpy: number; usd: number; jpy_24h_change?: number; usd_24h_change?: number }
>
type Onchain = { data?: { attributes?: Record<string, Record<string, string>> } }
type PoolResponse = {
  included?: { id: string; type: string; attributes?: { name?: string } }[]
  data?: {
    attributes?: {
      name?: string
      address?: string
      reserve_in_usd?: string
      volume_usd?: { h24?: string }
      transactions?: { h24?: { buys?: number; sells?: number } }
    }
    relationships?: { dex?: { data?: { id?: string } } }
  }[]
}
export type PriceFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<Response>
export const priceCache = new Map<string, { at: number; body: unknown }>()
// Server-side CoinGecko client. The API key stays in the Worker; the browser only sees derived numbers.
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ConfigError"
  }
}
export class UpstreamError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message)
    this.name = "UpstreamError"
  }
}

const PLANS = {
  demo: { base: "https://api.coingecko.com/api/v3", header: "x-cg-demo-api-key" },
  pro: { base: "https://pro-api.coingecko.com/api/v3", header: "x-cg-pro-api-key" },
}

// Responses are cached per URL for ttlMs. When CoinGecko rate-limits us (the Demo plan allows few calls),
// an answer up to staleMs old is reused instead of failing.
export function coingeckoClient(
  env: PayEnv,
  {
    fetch: doFetch = fetch,
    now = Date.now,
    ttlMs = 60_000,
    staleMs = 5 * 60_000,
  }: { fetch?: PriceFetch; now?: () => number; ttlMs?: number; staleMs?: number } = {},
) {
  const plan = (env.COINGECKO_PLAN || "demo").toLowerCase()
  if (plan !== "demo" && plan !== "pro")
    throw new ConfigError(`COINGECKO_PLAN must be demo or pro (it is "${plan}").`)
  if (!env.COINGECKO_API_KEY)
    throw new ConfigError("COINGECKO_API_KEY is not set, so prices cannot be fetched.")
  const { base, header } = PLANS[plan]
  const apiKey = env.COINGECKO_API_KEY

  async function get<T>(path: string): Promise<T> {
    const hit = priceCache.get(plan + path)
    if (hit && now() - hit.at < ttlMs) return hit.body as T
    const response = await doFetch(base + path, {
      headers: { accept: "application/json", [header]: apiKey },
    })
    if (!response.ok) {
      if (response.status === 429 && hit && now() - hit.at < staleMs) return hit.body as T
      const reason =
        response.status === 401 || response.status === 403
          ? "the API key is invalid or on the wrong plan"
          : response.status === 429
            ? "the rate limit was reached"
            : `HTTP ${response.status}`
      throw new UpstreamError(`Could not fetch from CoinGecko (${reason}).`, response.status)
    }
    const body = await response.json()
    priceCache.set(plan + path, { at: now(), body })
    return body as T
  }

  return {
    plan,
    async displayRates() {
      const body = await get<{ bitcoin?: Record<string, number> }>(
        "/simple/price?ids=bitcoin&vs_currencies=usd,jpy,eur,cny,krw",
      )
      return Object.fromEntries(
        Object.entries(body.bitcoin ?? {})
          .filter(([, n]) => Number.isFinite(n) && n > 0)
          .map(([k, n]) => [k.toUpperCase(), n]),
      )
    },
    // Aggregated market price in JPY and USD (CoinGecko /simple/price).
    async marketPrice(coingeckoId: string) {
      const body = await get<Market>(
        `/simple/price?ids=${encodeURIComponent(coingeckoId)}&vs_currencies=jpy,usd&include_24hr_change=true`,
      )
      const row = body?.[coingeckoId]
      if (!(row?.jpy > 0) || !(row?.usd > 0))
        throw new UpstreamError("CoinGecko has no yen price for this token.")
      return {
        jpy: row.jpy,
        usd: row.usd,
        change24h: row.jpy_24h_change ?? row.usd_24h_change ?? 0,
      }
    },
    // Solana DEX price and liquidity for a mint (CoinGecko onchain /simple/networks/solana/token_price).
    async onchainPrice(mint: string) {
      const body = await get<Onchain>(
        `/onchain/simple/networks/solana/token_price/${mint}?include_total_reserve_in_usd=true&include_24hr_vol=true`,
      )
      const attrs = body?.data?.attributes ?? {}
      const pick = (field: string) =>
        Number(attrs[field]?.[mint] ?? attrs[field]?.[`solana:${mint}`])
      const usd = pick("token_prices")
      if (!(usd > 0)) throw new UpstreamError("CoinGecko has no Solana DEX price for this token.")
      return {
        usd,
        totalReserveUsd: pick("total_reserve_in_usd") || 0,
        volume24hUsd: pick("h24_volume_usd") || 0,
      }
    },
    // Pools trading the mint (CoinGecko onchain /networks/solana/tokens/{mint}/pools, first page).
    async pools(mint: string) {
      const body = await get<PoolResponse>(`/onchain/networks/solana/tokens/${mint}/pools?page=1`)
      const dexes = new Map(
        (body?.included ?? [])
          .filter((i) => i.type === "dex")
          .map((i) => [i.id, i.attributes?.name]),
      )
      return (body?.data ?? []).map((pool) => ({
        name: pool.attributes?.name ?? "",
        dex:
          dexes.get(pool.relationships?.dex?.data?.id ?? "") ??
          pool.relationships?.dex?.data?.id ??
          "",
        address: pool.attributes?.address ?? "",
        reserveUsd: Number(pool.attributes?.reserve_in_usd) || 0,
        volume24hUsd: Number(pool.attributes?.volume_usd?.h24) || 0,
        trades24h:
          (Number(pool.attributes?.transactions?.h24?.buys) || 0) +
          (Number(pool.attributes?.transactions?.h24?.sells) || 0),
      }))
    },
  }
}
