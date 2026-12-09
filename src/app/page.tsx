import { shopRoute, metadataFor, type Query } from "../shop-route"
export const metadata = metadataFor("/")
export default async function Page({ searchParams }: { searchParams: Query }) {
  return (
    <>
      <script type="application/ld+json">
        {JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "Luster Devnet demo",
          url: "https://testnet.luster.finance/",
          inLanguage: "en",
        })}
      </script>
      {await shopRoute("/", searchParams)}
    </>
  )
}
