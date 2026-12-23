import { describe, expect, test } from "bun:test"

import { metadataFor, pages, redirectTarget } from "../src/routes.ts"

describe("routes", () => {
  test("Gacha, Market and Profile have stable routes", () => {
    expect(Object.keys(pages)).toEqual(["/", "/market", "/profile"])
    for (const path of [
      "/",
      "/profile",
      "/profile/",
      "/coins/07",
      "/coins/100",
      "/api/gacha/status",
      "/missing",
    ])
      expect(redirectTarget(path)).toBeNull()
  })

  test("retired pages redirect to the page that replaced them", () => {
    const moved = {
      "/draw": "/",
      "/coins": "/",
      "/activity": "/",
      "/shop": "/",
      "/shop/owl": "/",
      "/demo": "/",
      "/pay": "/market",
      "/pay/": "/market",
      "/portfolio": "/profile",
      "/coins/7": "/coins/07",
      "/coins/0": "/",
      "/coins/101": "/",
    }
    for (const [from, to] of Object.entries(moved)) expect(redirectTarget(from)).toBe(to)
  })

  test("each page has its own title, description and canonical URL; unknown paths are not indexed", () => {
    const market = metadataFor("/"),
      profile = metadataFor("/profile")
    expect(market.alternates?.canonical).toBe("https://testnet.luster.finance/?lang=en")
    expect(profile.alternates?.canonical).toBe("https://testnet.luster.finance/profile?lang=en")
    expect(market.title).not.toBe(profile.title)
    expect(market.description).not.toBe(profile.description)
    expect(market.openGraph.url).toBe("https://testnet.luster.finance/?lang=en")
    expect(market.robots.index).toBe(true)
    expect(metadataFor(null).robots.index).toBe(false)
    expect(metadataFor(null).alternates).toBeUndefined()
  })
})
