import type { Page } from "@playwright/test"

import { rentPerByte } from "../scripts/pr-preview/purchase-scenarios"
import { clusters } from "../src/clusters"

/** Answers the read that a draw's fee is made of. Draw now takes a press only beside a fee the page could read. */
export const answerRent = (page: Page) =>
  page.route(clusters.devnet.rpc + "**", (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getMinimumBalanceForRentExemption") return route.fallback()
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: (Number(params[0]) + 128) * rentPerByte },
    })
  })
