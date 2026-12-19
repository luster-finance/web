import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"

// Any address that is neither a page nor a retired page (those redirect in src/proxy.ts).
export const metadata = metadataFor(null)
export default function Page() {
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
