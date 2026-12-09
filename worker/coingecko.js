// Server-side CoinGecko client. The API key stays in the Worker; the browser only sees derived numbers.
export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError' }
}
export class UpstreamError extends Error {
  constructor(message, status) { super(message); this.name = 'UpstreamError'; this.status = status }
}

const PLANS = {
  demo: { base: 'https://api.coingecko.com/api/v3', header: 'x-cg-demo-api-key' },
  pro: { base: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' },
}

// Responses are cached per URL for ttlMs. When CoinGecko rate-limits us (the Demo plan allows few calls),
// an answer up to staleMs old is reused instead of failing.
export function coingeckoClient(env, { fetch: doFetch = fetch, now = Date.now, ttlMs = 60_000, staleMs = 5 * 60_000 } = {}) {
  const plan = (env.COINGECKO_PLAN || 'demo').toLowerCase()
  if (!PLANS[plan]) throw new ConfigError(`COINGECKO_PLAN は demo か pro にしてください（今は "${plan}"）。`)
  if (!env.COINGECKO_API_KEY) throw new ConfigError('COINGECKO_API_KEY が設定されていないため、価格を取得できません。')
  const { base, header } = PLANS[plan]
  const cache = coingeckoClient.cache ??= new Map()

  async function get(path) {
    const hit = cache.get(plan + path)
    if (hit && now() - hit.at < ttlMs) return hit.body
    const response = await doFetch(base + path, { headers: { accept: 'application/json', [header]: env.COINGECKO_API_KEY } })
    if (!response.ok) {
      if (response.status === 429 && hit && now() - hit.at < staleMs) return hit.body
      const reason = response.status === 401 || response.status === 403 ? 'API キーが無効か、プランが合っていません'
        : response.status === 429 ? '呼び出し回数の上限に達しました' : `HTTP ${response.status}`
      throw new UpstreamError(`CoinGecko から取得できませんでした（${reason}）。`, response.status)
    }
    const body = await response.json()
    cache.set(plan + path, { at: now(), body })
    return body
  }

  return {
    plan,
    // Aggregated market price in JPY and USD (CoinGecko /simple/price).
    async marketPrice(coingeckoId) {
      const body = await get(`/simple/price?ids=${encodeURIComponent(coingeckoId)}&vs_currencies=jpy,usd&include_24hr_change=true`)
      const row = body?.[coingeckoId]
      if (!(row?.jpy > 0) || !(row?.usd > 0)) throw new UpstreamError('CoinGecko に円建ての価格がありません。')
      return { jpy: row.jpy, usd: row.usd, change24h: row.jpy_24h_change ?? row.usd_24h_change ?? 0 }
    },
    // Solana DEX price and liquidity for a mint (CoinGecko onchain /simple/networks/solana/token_price).
    async onchainPrice(mint) {
      const body = await get(`/onchain/simple/networks/solana/token_price/${mint}?include_total_reserve_in_usd=true&include_24hr_vol=true`)
      const attrs = body?.data?.attributes ?? {}
      const pick = field => Number(attrs[field]?.[mint] ?? attrs[field]?.[`solana:${mint}`])
      const usd = pick('token_prices')
      if (!(usd > 0)) throw new UpstreamError('CoinGecko に Solana 上の価格がありません。')
      return { usd, totalReserveUsd: pick('total_reserve_in_usd') || 0, volume24hUsd: pick('h24_volume_usd') || 0 }
    },
    // Pools trading the mint (CoinGecko onchain /networks/solana/tokens/{mint}/pools, first page).
    async pools(mint) {
      const body = await get(`/onchain/networks/solana/tokens/${mint}/pools?page=1`)
      const dexes = new Map((body?.included ?? []).filter(i => i.type === 'dex').map(i => [i.id, i.attributes?.name]))
      return (body?.data ?? []).map(pool => ({
        name: pool.attributes?.name ?? '',
        dex: dexes.get(pool.relationships?.dex?.data?.id) ?? pool.relationships?.dex?.data?.id ?? '',
        address: pool.attributes?.address ?? '',
        reserveUsd: Number(pool.attributes?.reserve_in_usd) || 0,
        volume24hUsd: Number(pool.attributes?.volume_usd?.h24) || 0,
        trades24h: (Number(pool.attributes?.transactions?.h24?.buys) || 0) + (Number(pool.attributes?.transactions?.h24?.sells) || 0),
      }))
    },
  }
}
