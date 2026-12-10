import { errorDetails } from "../src/errors"
import { tokens } from "../src/pay/tokens.ts"
import { ConfigError, UpstreamError } from "./coingecko.ts"
import type { PayEnv } from "./env"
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
    programId: env.INVENTORY_PROGRAM_ID || null,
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

export async function handleApi(request: Request, env: PayEnv) {
  const { pathname } = new URL(request.url)
  try {
    if (pathname === "/api/pay/config" && request.method === "GET") return json(config(env))
    if (pathname === "/api/pay/quote" && request.method === "POST") {
      let body
      try {
        body = await request.json()
      } catch {
        throw new BadRequest("Send the request as JSON.")
      }
      return json(await quote(env, body))
    }
    return missingEndpoint()
  } catch (error) {
    return failure(error)
  }
}
