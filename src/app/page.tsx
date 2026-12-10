import { MarketPage } from "../market-page"
import { metadataFor } from "../routes"
import { Site } from "../site"

export const metadata = metadataFor("/")
export default function Page() {
  return (
    <Site path="/">
      <script type="application/ld+json">
        {JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Luster Devnet demo",
          url: "https://testnet.luster.finance/",
          inLanguage: "en",
        })}
      </script>
      <MarketPage />
    </Site>
  )
}
