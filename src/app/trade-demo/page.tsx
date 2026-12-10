import { env } from "cloudflare:workers"
import { notFound } from "next/navigation"

import { requestDisplay } from "../../i18n/server"
import { TradeDemo } from "./trade-demo"

export const metadata = { title: "Trade demo · Luster", robots: { index: false, follow: false } }

export default async function Page() {
  if (env.TRADE_DEMO !== "true") notFound()
  const { locale } = await requestDisplay()
  return <TradeDemo locale={locale} />
}
