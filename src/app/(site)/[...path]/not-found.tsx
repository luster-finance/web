import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"

export const metadata = metadataFor(null)
export default function NotFound() {
  return (
    <Screen path={null}>
      <div className="empty">
        <h1>Page not found</h1>
        <a className="btn btn-primary" href="/">
          Open the market
        </a>
      </div>
    </Screen>
  )
}
