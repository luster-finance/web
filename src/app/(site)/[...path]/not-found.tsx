import { Screen } from "../../../site"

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
