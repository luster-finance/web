// Fixed answers of the services that the built page reads by itself. The browser gets them from the proxy in
// e2e/test.ts, so a test needs no `page.route` for them, which would also turn the browser's cache off.
import { readFileSync } from "node:fs"

import { rentPerByte } from "../scripts/pr-preview/purchase-scenarios"
import { clusters } from "../src/clusters"
import { app } from "./phantom"

export type Answer = { type: string; body: string | Buffer }
const json = (value: unknown): Answer => ({ type: "application/json", body: JSON.stringify(value) })

type Request = { method: string; path: string; body: string }
const devnet = new URL(clusters.devnet.rpc).host

/** By host. A connection to any other host is already a failure. */
export const answers: Record<string, (request: Request) => Answer | null> = {
  // Gacha shows every visitor the network cost, which it works out from the rent.
  [devnet]({ method: verb, path, body }) {
    if (verb !== "POST" || path !== "/") return null
    const { id, method, params } = JSON.parse(body) as {
      id: unknown
      method: string
      params: unknown[]
    }
    return method === "getMinimumBalanceForRentExemption"
      ? json({ jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte })
      : null
  },
  // The public build runs the real Privy SDK. It starts from the app's public settings.
  "auth.privy.io"({ method, path }) {
    const name = `${method} ${path}`
    if (name === `GET /api/v1/apps/${app.id}`) return json(app)
    if (name === "POST /api/v1/analytics_events") return json({})
    if (name === `GET /apps/${app.id}/embedded-wallets`)
      return { type: "text/html", body: "<!doctype html><title>Wallet fixture</title>" }
    return null
  },
  // The list of wallets in Privy's sign-in window.
  "explorer-api.walletconnect.com": ({ method, path }) =>
    method === "GET" && path === "/v3/wallets" ? json({ listings: {}, count: 0, total: 0 }) : null,
  // WebKit can establish a proxy connection before Playwright intercepts the new tab's navigation.
  "faucet.solana.com": ({ method, path }) =>
    method === "GET" && path === "/"
      ? { type: "text/plain", body: "Isolated Faucet fixture" }
      : null,
  "luster.finance": ({ method, path }) =>
    method === "GET" && path === "/brand/avatar-ink-400.png"
      ? { type: "image/png", body: readFileSync("public/brand/apple-touch-icon.png") }
      : null,
}

/** The answer to one request, or null when the tests have none. */
export const answer = (method: string, url: URL, body: string) =>
  Object.hasOwn(answers, url.host) ? answers[url.host]!({ method, path: url.pathname, body }) : null
