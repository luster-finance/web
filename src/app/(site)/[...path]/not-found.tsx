import notFoundDisplay from "../../../edition/not-found-display.json"
import { missingAction, missingHeading } from "../../../i18n/error-messages"
import { labels } from "../../../i18n/labels"
import { requestDisplay } from "../../../i18n/server"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"

export async function generateMetadata() {
  return metadataFor(null, (await requestDisplay()).locale)
}

export default async function NotFound() {
  const display = await requestDisplay()
  const { copy } = labels(display)
  return (
    <Screen path={null}>
      <div className="empty">
        <h1>{display.locale === "en" ? notFoundDisplay.heading : copy(missingHeading)}</h1>
        <a
          className="btn btn-primary"
          data-locale-path="/market"
          href={display.linkedLocale ? "/market?lang=" + display.locale : "/market"}
        >
          {copy(missingAction)}
        </a>
      </div>
    </Screen>
  )
}
