import { freeDrawIntentScript } from "../../../edition/free-draw-intent"
import { requestRentReturn } from "../../../gacha/rent-return.server"
import { requestDisplay } from "../../../i18n/server"
import { ProfilePage } from "../../../profile-page"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"

// Keeps a press on Draw now that comes before the shell. Once the shell knows that a visitor is signed out,
// Profile offers no draw, so the last visit's hint decides here.
const earlyDrawScript = `if(document.documentElement.dataset.sessionHint==="in"){${freeDrawIntentScript}}`

export async function generateMetadata() {
  return metadataFor("/profile", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Screen path="/profile">
      <script dangerouslySetInnerHTML={{ __html: earlyDrawScript }} />
      <ProfilePage display={await requestDisplay()} rentReturns={await requestRentReturn()} />
    </Screen>
  )
}
