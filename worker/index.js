import { tokens } from '../src/pay/tokens.js'
import { ConfigError, UpstreamError } from './coingecko.js'
import { BadRequest, quote, signerFrom, ticketPriceJpy } from './quote.js'
import { handleV3, indexRun, Invalid, NotFound } from './v3/api.js'

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

function failure(error) {
  if (error instanceof BadRequest) return json({ error: error.message, code: 'bad_request' }, 400)
  if (error instanceof ConfigError) return json({ error: error.message, code: 'config' }, 503)
  if (error instanceof UpstreamError) return json({ error: error.message, code: 'upstream' }, 502)
  console.error(error)
  return json({ error: 'Could not build a quote. Try again in a moment.', code: 'internal' }, 500)
}

// GET /api/pay/config: what the page needs before quoting. Says what is missing instead of failing.
function config(env) {
  const problems = []
  let signer = null, ticketJpy = null
  try { ticketJpy = ticketPriceJpy(env) } catch (error) { problems.push(error.message) }
  if (env.COINGECKO_PLAN !== 'mock' && !env.COINGECKO_API_KEY) problems.push('COINGECKO_API_KEY is not set, so prices cannot be fetched.')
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
      try { body = await request.json() } catch { throw new BadRequest('Send the request as JSON.') }
      return json(await quote(env, body))
    }
    return json({ error: 'Not found' }, 404)
  } catch (error) { return failure(error) }
}

async function v3(request, env, ctx) {
  try {
    const { status, body } = await handleV3(request, env, ctx)
    return json(body, status)
  } catch (error) {
    if (error instanceof Invalid) return json({ error: error.message, code: 'bad_request' }, 400)
    if (error instanceof NotFound) return json({ error: error.message, code: 'not_found' }, 404)
    console.error(error)
    return json({ error: 'The index could not answer. Try again in a moment.', code: 'internal' }, 500)
  }
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/api/v3/')) return v3(request, env, ctx)
    if (pathname.startsWith('/api/')) return handleApi(request, env)
    return env.ASSETS.fetch(request)
  },
  // Cron: keeps the Edition V3 index current even when nobody has the page open.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(indexRun(env).catch(error => console.error('scheduled index run failed', error)))
  },
}
