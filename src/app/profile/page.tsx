import { requestDisplay } from "../../i18n/server"
import { ProfilePage } from "../../profile-page"
import { metadataFor } from "../../routes"
import { Site } from "../../site"
export async function generateMetadata() {
  return metadataFor("/profile", (await requestDisplay()).locale)
}
export default async function Page() {
  return (
    <Site path="/profile">
      <ProfilePage />
    </Site>
  )
}
