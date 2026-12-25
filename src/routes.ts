import { missingDescription, missingHeading } from "./i18n/error-messages"
import { message } from "./i18n/messages"
import { locales, type Locale } from "./i18n/preferences"
import { asset, coinDisplayName, coinPath, ORIGIN, PACK_NAME, SIZE } from "./inventory/v3"

export type PageId = "gacha" | "market" | "profile" | "coin"
export const pages = {
  "/": {
    id: "gacha",
    name: "Gacha",
    title: "Coin gacha on Solana Devnet · Luster",
    description: "Draw one of 100 pre-minted fictional coins on Solana Devnet with test SOL.",
  },
  "/market": {
    id: "market",
    name: "Market",
    title: "Market · Luster Devnet",
    description: "Browse each coin in the Luster Coin Pack and its pool status.",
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
export type PagePath = keyof typeof pages | `/coins/${number}`
export function asPagePath(pathname: string): PagePath | null {
  const path = pathname.replace(/\/+$/, "") || "/"
  if (path === "/" || path === "/market" || path === "/profile") return path
  const match = /^\/coins\/(\d{1,3})$/.exec(path)
  return match && +match[1]! >= 1 && +match[1]! <= SIZE ? (path as PagePath) : null
}
export function pageFor(path: PagePath) {
  if (path === "/" || path === "/market" || path === "/profile") return pages[path]
  const name = coinDisplayName(asset(Number(path.slice(7))))
  return {
    id: "coin" as const,
    name,
    title: name + " · Luster",
    description: PACK_NAME,
  }
}

const toMarket = new Set(["/draw", "/coins", "/activity", "/shop", "/demo"])

/**
 * Where a retired address now lives, or null for a current page or an unknown path. Trailing slashes are ignored.
 * `/coins/NN` is the `external_url` of the published coin metadata, so it stays on the individual coin's canonical page.
 */
export function redirectTarget(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, "") || "/"
  // The token ticket is gone. Market is where its coins are listed now.
  if (path === "/pay") return "/market"
  if (toMarket.has(path) || path.startsWith("/shop/")) return "/"
  if (path === "/portfolio") return "/profile"
  const serial = /^\/coins\/(\d{1,3})$/.exec(path)?.[1]
  if (serial) {
    const n = Number(serial)
    if (n < 1 || n > SIZE) return "/"
    return path === coinPath(n) ? null : coinPath(n)
  }
  return null
}

const image = ORIGIN + "/images/devnet-social.jpg"
export function metadataFor(path: PagePath | null, locale: Locale = "en") {
  const page = path ? pageFor(path) : null
  const title = page
    ? message(page.title, locale)
    : message(missingHeading, locale) + " · Luster Devnet"
  const description = message(page?.description ?? missingDescription, locale)
  const base = ORIGIN + (path ?? "/")
  const canonical = base + "?lang=" + locale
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
