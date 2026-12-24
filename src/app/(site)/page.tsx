import { env } from "cloudflare:workers"

import { showRentReturn } from "../../../worker/env"
import { requestDisplay } from "../../i18n/server"
import { MarketPage } from "../../market-page"
import { metadataFor } from "../../routes"
import { Screen } from "../../site"
export async function generateMetadata() {
  return metadataFor("/", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Screen path="/">
      <script type="application/ld+json">
        {JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Luster Devnet demo",
          url: metadataFor("/", (await requestDisplay()).locale).openGraph.url,
          inLanguage: (await requestDisplay()).locale,
        })}
      </script>
      <MarketPage display={await requestDisplay()} rentReturns={showRentReturn(env)} />
    </Screen>
  )
}
