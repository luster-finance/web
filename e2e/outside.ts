// Fixed answers of the services that the built page reads by itself. The browser gets them from the proxy in
// e2e/test.ts, so a test needs no `page.route` for them, which would also turn the browser's cache off.
import { readFileSync } from "node:fs"

import { rentPerByte } from "../scripts/pr-preview/purchase-scenarios"
import { clusters } from "../src/clusters"
import { app } from "./phantom"

export type Answer = { type: string; body: string | Buffer }
const json = (value: unknown): Answer => ({ type: "application/json", body: JSON.stringify(value) })

/** The answer to one request, or null when the tests have none. */
export function answer(method: string, url: URL, body: string): Answer | null {
  const name = `${method} ${url.host}${url.pathname}`
  // Gacha shows every visitor the network cost, which it works out from the rent.
  if (name === "POST " + new URL(clusters.devnet.rpc).host + "/") {
    const { id, method, params } = JSON.parse(body) as {
      id: unknown
      method: string
      params: unknown[]
    }
    return method === "getMinimumBalanceForRentExemption"
      ? json({ jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte })
      : null
  }
  // The public build runs the real Privy SDK. It starts from the app's public settings.
  if (name === `GET auth.privy.io/api/v1/apps/${app.id}`) return json(app)
  if (name === "POST auth.privy.io/api/v1/analytics_events") return json({})
  if (name === `GET auth.privy.io/apps/${app.id}/embedded-wallets`)
    return { type: "text/html", body: "<!doctype html><title>Wallet fixture</title>" }
  // The list of wallets in Privy's sign-in window.
  if (name === "GET explorer-api.walletconnect.com/v3/wallets")
    return json({ listings: {}, count: 0, total: 0 })
  if (name === "GET luster.finance/brand/avatar-ink-400.png")
    return { type: "image/png", body: readFileSync("public/brand/apple-touch-icon.png") }
  return null
}
