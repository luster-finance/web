import { tokens } from '../src/pay/tokens.js'
import { ConfigError, UpstreamError } from './coingecko.js'
import { BadRequest, quote, signerFrom, ticketPriceJpy } from './quote.js'

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

function failure(error) {
  if (error instanceof BadRequest) return json({ error: error.message, code: 'bad_request' }, 400)
  if (error instanceof ConfigError) return json({ error: error.message, code: 'config' }, 503)
  if (error instanceof UpstreamError) return json({ error: error.message, code: 'upstream' }, 502)
  console.error(error)
  return json({ error: '見積りを作れませんでした。時間をおいてもう一度お試しください。', code: 'internal' }, 500)
}

// GET /api/pay/config: what the page needs before quoting. Says what is missing instead of failing.
function config(env) {
  const problems = []
  let signer = null, ticketJpy = null
  try { ticketJpy = ticketPriceJpy(env) } catch (error) { problems.push(error.message) }
  if (env.COINGECKO_PLAN !== 'mock' && !env.COINGECKO_API_KEY) problems.push('COINGECKO_API_KEY が設定されていないため、価格を取得できません。')
  try { signer = signerFrom(env).publicKey } catch (error) { problems.push(error.message) }
  return {
    ticketJpy, signer, programId: env.PAID_PROGRAM_ID || null, recipient: env.QUOTE_RECIPIENT || null,
    source: env.COINGECKO_PLAN === 'mock' ? 'mock' : 'coingecko', problems,
    tokens: tokens.map(({ id, symbol, name, decimals, mint, devnet }) => ({ id, symbol, name, decimals, mainnetMint: mint, devnet })),
  }
}

export async function handleApi(request, env) {
  const { pathname } = new URL(request.url)
  try {
    if (pathname === '/api/pay/config' && request.method === 'GET') return json(config(env))
    if (pathname === '/api/pay/quote' && request.method === 'POST') {
      let body
      try { body = await request.json() } catch { throw new BadRequest('JSON で送ってください。') }
      return json(await quote(env, body))
    }
    return json({ error: 'Not found' }, 404)
  } catch (error) { return failure(error) }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) return handleApi(request, env)
    return env.ASSETS.fetch(request)
  },
}
