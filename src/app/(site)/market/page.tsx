import { requestDisplay } from "../../../i18n/server"
import { MarketCatalog } from "../../../market-catalog"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"
import { CoinPrefetch } from "./coin-prefetch"

export async function generateMetadata() {
  return metadataFor("/market", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Screen path="/market">
      <MarketCatalog display={await requestDisplay()} />
      <CoinPrefetch />
    </Screen>
  )
}
