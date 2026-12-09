import { ShopPage, pageTitle } from "./shop-page"

export type Query = Promise<Record<string, string | string[] | undefined>>
export const metadataFor = (path: string) => ({ title: pageTitle(path) + " · Luster Devnet" })
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export async function shopRoute(path: string, searchParams: Query) {
  const query = await searchParams
  return (
    <ShopPage
      path={path}
      cluster={first(query.cluster) === "testnet" ? "testnet" : "devnet"}
      series={first(query.series) === "v1" ? "v1" : "v2"}
    />
  )
}
