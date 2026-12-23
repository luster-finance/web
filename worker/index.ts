import { errorDetails } from "../src/errors"
import { tokens } from "../src/pay/tokens.ts"
import { ConfigError, UpstreamError } from "./coingecko.ts"
import type { GachaEnv, PayEnv } from "./env"
import { BadRequest, quote, signerFrom, ticketPriceJpy } from "./quote.ts"

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  })

function failure(error: unknown) {
  if (error instanceof BadRequest) return json({ error: error.message, code: "bad_request" }, 400)
  if (error instanceof ConfigError) return json({ error: error.message, code: "config" }, 503)
  if (error instanceof UpstreamError) return json({ error: error.message, code: "upstream" }, 502)
  console.error(error)
  return json({ error: "Could not build a quote. Try again in a moment.", code: "internal" }, 500)
}

// GET /api/pay/config: what the page needs before quoting. Says what is missing instead of failing.
export function config(env: PayEnv) {
  const problems = []
  let signer = null,
    ticketJpy = null
  try {
    ticketJpy = ticketPriceJpy(env)
  } catch (error) {
    problems.push(errorDetails(error).message)
  }
  if (env.COINGECKO_PLAN !== "mock" && !env.COINGECKO_API_KEY)
    problems.push("COINGECKO_API_KEY is not set, so prices cannot be fetched.")
  try {
    signer = signerFrom(env).publicKey
  } catch (error) {
    problems.push(errorDetails(error).message)
  }
  return {
    ticketJpy,
    signer,
    programId: env.PAID_PROGRAM_ID || null,
    recipient: env.QUOTE_RECIPIENT || null,
    source: env.COINGECKO_PLAN === "mock" ? "mock" : "coingecko",
    problems,
    tokens: tokens.map(({ id, symbol, name, decimals, mint, devnet }) => ({
      id,
      symbol,
      name,
      decimals,
      mainnetMint: mint,
      devnet,
    })),
  }
}

export const missingEndpoint = () => json({ error: "Not found" }, 404)

const quoteStatus = { signed: 200, limited: 429, stopped: 503, unavailable: 503 }

async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new BadRequest("Send the request as JSON.")
  }
}

export async function handleApi(request: Request, env: PayEnv & GachaEnv) {
  const { pathname } = new URL(request.url)
  try {
    // The draw SDK loads on demand, so the other routes start without it.
    if (pathname === "/api/gacha/status" && request.method === "GET")
      return json(await (await import("./gacha.ts")).drawIntake(env))
    if (pathname === "/api/gacha/quote" && request.method === "POST") {
      const body = await jsonBody(request)
      const clientIp = request.headers.get("cf-connecting-ip") ?? "unknown"
      const reply = await (await import("./gacha.ts")).drawQuote(env, body, clientIp)
      return json(reply, quoteStatus[reply.state])
    }
    if (pathname === "/api/pay/config" && request.method === "GET") return json(config(env))
    if (pathname === "/api/pay/quote" && request.method === "POST")
      return json(await quote(env, await jsonBody(request)))
    return missingEndpoint()
  } catch (error) {
    return failure(error)
  }
}
