import { coins, type Cluster } from "./catalog"
export type Series = "v1" | "v2"
export type ShopPageProps = { path: string; cluster: Cluster; series: Series }

const titles: Record<string, string> = {
  "/": "Draw one of 100 coins",
  "/coins": "Gallery",
  "/draw": "Draw a coin",
  "/portfolio": "Portfolio",
  "/activity": "Activity",
  "/pay": "Pay with a Solana token",
}
export function pageTitle(path: string, series: Series = "v2") {
  if (path === "/shop") return series === "v1" ? "Edition V1 draw" : "Edition V2 NFT draw"
  if (path === "/demo") return series === "v1" ? "Edition V1 records" : "Edition V2 records"
  return (
    titles[path] ??
    coins.find((c) => path === "/shop/" + c.id)?.english ??
    (/^\/coins\/(\d{1,3})$/.test(path) ? "Coin #" + path.split("/").pop() : "Page not found")
  )
}
