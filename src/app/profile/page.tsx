import { ProfilePage } from "../../profile-page"
import { metadataFor } from "../../routes"
import { Site } from "../../site"

export const metadata = metadataFor("/profile")
export default function Page() {
  return (
    <Site path="/profile">
      <ProfilePage />
    </Site>
  )
}
