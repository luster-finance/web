import type { GachaEnv } from "./env"
import { BadRequest } from "./quote-signer.ts"

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  })

function failure(error: unknown) {
  if (error instanceof BadRequest) return json({ error: error.message, code: "bad_request" }, 400)
  console.error(error)
  return json({ error: "Could not build a quote. Try again in a moment.", code: "internal" }, 500)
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

export async function handleApi(request: Request, env: GachaEnv) {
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
    return missingEndpoint()
  } catch (error) {
    return failure(error)
  }
}
