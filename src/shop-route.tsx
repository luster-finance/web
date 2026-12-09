import { hasIntro, intros } from "./edition/intro"
import { ORIGIN, SIZE, asset, coinPath } from "./inventory/v3"
import { pageTitle, type Series } from "./routes"
import { ShopPage } from "./shop-page"

export type Query = Promise<Record<string, string | string[] | undefined>>
export function metadataFor(path: string, series: Series = "v2") {
  const name = pageTitle(path, series)
  const serial = /^\/coins\/(\d{1,3})$/.exec(path)?.[1]
  const coin =
    serial && Number(serial) >= 1 && Number(serial) <= SIZE ? asset(Number(serial)) : null
  const title = (coin?.name ?? name) + " · Luster Devnet"
  const canonical = ORIGIN + (coin ? coinPath(coin.serial) : path)
  const description = hasIntro(path)
    ? intros[path].description
    : path === "/pay"
      ? "Price a ¥500 demo ticket in Solana tokens with live CoinGecko quotes. Try payment with test SOL or USDC on Solana Devnet."
      : coin
        ? coin.name +
          ", a fictional Edition V3 coin. Explore its design, owner and transfer history on Solana Devnet."
        : name + " from Luster’s earlier fictional coin editions on Solana Devnet."
  const image = ORIGIN + "/images/devnet-social.jpg"
  return {
    title,
    description,
    alternates: { canonical },
    robots: { index: name !== "Page not found" && (!serial || !!coin), follow: true },
    openGraph: {
      type: "website",
      url: canonical,
      title,
      description,
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          alt: "Luster Solana Devnet demo featuring the fictional Owl coin",
        },
      ],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  }
}
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export function querySeries(query: Awaited<Query>): Series {
  return first(query.series) === "v1" ? "v1" : "v2"
}

export async function shopRoute(path: string, searchParams: Query) {
  const query = await searchParams
  return (
    <ShopPage
      path={path}
      cluster={first(query.cluster) === "testnet" ? "testnet" : "devnet"}
      series={querySeries(query)}
    />
  )
}
