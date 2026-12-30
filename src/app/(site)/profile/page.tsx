import { requestRentReturn } from "../../../gacha/rent-return.server"
import { requestDisplay } from "../../../i18n/server"
import { ProfilePage } from "../../../profile-page"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"

export async function generateMetadata() {
  return metadataFor("/profile", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Screen path="/profile">
      <ProfilePage display={await requestDisplay()} rentReturns={await requestRentReturn()} />
    </Screen>
  )
}
