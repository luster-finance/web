import { CoinGrid, MarketSortFilterTrigger } from "../../../coin-grid"
import { labels } from "../../../i18n/labels"
import { requestDisplay } from "../../../i18n/server"
import { PACK_NAME } from "../../../inventory/v3"
import { metadataFor } from "../../../routes"
import { Screen } from "../../../site"
export async function generateMetadata() {
  return metadataFor("/market", (await requestDisplay()).locale)
}
export default async function Page() {
  const display = await requestDisplay()
  const { copy } = labels(display)
  return (
    <Screen path="/market">
      <section className="market-catalog">
        <header className="catalog-head">
          <div className="catalog-title">
            <h1>{copy("Market")}</h1>
            <MarketSortFilterTrigger display={display} />
          </div>
          <div className="pack-link">
            <img src="/gacha/pack.webp" alt="" width="45" height="60" />
            <div>
              <b>{PACK_NAME}</b>
              <small id="market-left">—</small>
            </div>
            <a
              className="btn btn-primary"
              data-free-draw=""
              data-locale-path="/"
              href={display.linkedLocale ? "/?lang=" + display.locale + "#m-action" : "/#m-action"}
            >
              {copy("Draw now")}
            </a>
          </div>
        </header>
        <small id="market-fresh" role="status" />
        <CoinGrid market display={display} />
        <a
          className="btn btn-secondary"
          data-locale-path="/trade-demo"
          href={"/trade-demo?lang=" + display.locale}
        >
          {copy("Try a demo trade")}
        </a>
      </section>
    </Screen>
  )
}
