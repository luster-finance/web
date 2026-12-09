// Points the page's default (Devnet) RPC at the local validator, keeping the genesis check meaningful.
import type { Page } from "@playwright/test"

import config from "../src/contracts/clusters.json" with { type: "json" }
import { LOCAL_RPC } from "./chain.ts"

export async function useLocalChain(page: Page) {
  await page.route(/api\.devnet\.solana\.com/, async (route) => {
    const body = route.request().postDataJSON()
    if (body?.method === "getGenesisHash")
      return route.fulfill({
        json: { jsonrpc: "2.0", id: body.id, result: config.devnet.genesisHash },
      })
    const response = await fetch(LOCAL_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    await route.fulfill({
      status: response.status,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body: await response.text(),
    })
  })
}
