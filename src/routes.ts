import { message } from "./i18n/messages"
import { locales, type Locale } from "./i18n/preferences"
import { ORIGIN, SIZE } from "./inventory/v3"

// The site has two pages. Every earlier address answers with a permanent redirect to one of them.
export type PageId = "market" | "profile"
export const pages = {
  "/": {
    id: "market",
    name: "Market",
    title: "Coin gacha on Solana Devnet · Luster",
    description:
      "Draw one of 100 pre-minted fictional coins on Solana Devnet. Free with test SOL, or pay a ¥500 ticket with any Solana token at the live CoinGecko rate.",
  },
  "/profile": {
    id: "profile",
    name: "Profile",
    title: "Profile · Luster Devnet",
    description: "Your Luster coins, pull history and wallet on Solana Devnet.",
  },
} as const satisfies Record<
  string,
  { id: PageId; name: string; title: string; description: string }
>
export type PagePath = keyof typeof pages

const toMarket = new Set(["/draw", "/coins", "/activity", "/shop", "/demo"])

/**
 * Where a retired address now lives, or null for a current page or an unknown path. Trailing slashes are ignored.
 * `/coins/NN` is the `external_url` of the published coin metadata, so it opens that coin's sheet on Market.
 */
export function redirectTarget(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "") || "/"
  if (toMarket.has(path) || path.startsWith("/shop/")) return "/"
  if (path === "/pay") return "/?pay=1"
  if (path === "/portfolio") return "/profile"
  const serial = /^\/coins\/(\d{1,3})$/.exec(path)?.[1]
  if (serial) {
    const n = Number(serial)
    return n >= 1 && n <= SIZE ? `/?coin=${String(n).padStart(2, "0")}` : "/"
  }
  return null
}

const image = ORIGIN + "/images/devnet-social.jpg"
export function metadataFor(path: PagePath | null, locale: Locale = "en") {
  const page = path ? pages[path] : null
  const title = message(page?.title ?? "Page not found · Luster Devnet", locale)
  const description = message(
    page?.description ?? "This page does not exist on the Luster Devnet demo.",
    locale,
  )
  const base = ORIGIN + (path ?? "/")
  const canonical = locale === "en" ? base : base + "?lang=" + locale
  return {
    title,
    description,
    ...(page
      ? {
          alternates: {
            canonical,
            languages: {
              ...Object.fromEntries(locales.map((l) => [l, base + "?lang=" + l])),
              "x-default": base,
            },
          },
        }
      : {}),
    robots: { index: !!page, follow: true },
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
