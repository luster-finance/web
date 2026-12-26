import { requestRentReturn } from "../../../gacha/rent-return.server"
import { requestDisplay } from "../../../i18n/server"
import { MarketCatalog } from "../../../market-catalog"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"
export async function generateMetadata() {
  return metadataFor("/market", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Screen path="/market">
      <MarketCatalog display={await requestDisplay()} rentReturns={await requestRentReturn()} />
    </Screen>
  )
}
