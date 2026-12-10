import { requestDisplay } from "../i18n/server"
import { MarketPage } from "../market-page"
import { metadataFor } from "../routes"
import { Site } from "../site"
export async function generateMetadata() {
  return metadataFor("/", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Site path="/">
      <script type="application/ld+json">
        {JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Luster Devnet demo",
          url: "https://testnet.luster.finance/",
          inLanguage: (await requestDisplay()).locale,
        })}
      </script>
      <MarketPage />
    </Site>
  )
}
