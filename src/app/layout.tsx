import { env } from "cloudflare:workers"
import { headers } from "next/headers"
import type { ReactNode } from "react"

import { productionFrame, validId } from "../analytics/events"
import { Analytics } from "../analytics/screen"
import { drawIntentPageScript } from "../edition/draw-intent"
import { requestRentReturn } from "../gacha/rent-return.server"
import { labels } from "../i18n/labels"
import { requestDisplay } from "../i18n/server"
import { documentMotionScript } from "../route-motion"
import { sessionHintScript } from "../session-hint"

import "../style.css"

export const metadata = {
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/favicon-32.png", sizes: "32x32" },
    ],
    apple: "/brand/apple-touch-icon.png",
  },
}
export const viewport = { viewportFit: "cover", themeColor: "#f6f4ee" }
export default async function Layout({ children }: { children: ReactNode }) {
  const frameOrigin = env.GA4_FRAME_ORIGIN === productionFrame ? productionFrame : ""
  const id =
    (await headers()).get("host") === "testnet.luster.finance" &&
    frameOrigin &&
    validId(env.GA4_MEASUREMENT_ID)
      ? env.GA4_MEASUREMENT_ID
      : ""
  const d = await requestDisplay()
  const { copy } = labels(d)
  return (
    <html
      lang={d.locale}
      suppressHydrationWarning
      data-rent-returns={(await requestRentReturn()) ? "1" : undefined}
      data-currency={d.currency}
      data-rate-date={d.rateDate ?? undefined}
      data-rates={JSON.stringify(d.rates)}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: documentMotionScript + sessionHintScript + drawIntentPageScript,
          }}
        />
        <meta name="luster-ga4" content={id} data-frame={id ? frameOrigin : ""} />
        <link
          rel="preload"
          href="/fonts/Newsreader-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/Geist-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body>
        <a className="skip" href="#content">
          {copy("Skip to content")}
        </a>
        <Analytics />
        {children}
        <noscript>{copy("This demo needs JavaScript.")}</noscript>
      </body>
    </html>
  )
}
