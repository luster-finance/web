import { CoinGrid, MarketSortFilterTrigger } from "./coin-grid"
import { DrawCost } from "./draw-cost"
import { marketDepartureScript } from "./edition/market-departure-entry"
import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"
import { PACK_NAME } from "./inventory/v3"

export function MarketCatalog({
  display,
  first,
  rentReturns,
}: {
  display: Display
  first?: number
  rentReturns: boolean
}) {
  const { copy } = labels(display)
  return (
    <section className="market-catalog">
      {first === undefined && (
        <script dangerouslySetInnerHTML={{ __html: marketDepartureScript }} />
      )}
      <header className="catalog-head">
        <div className="catalog-title">
          <h1>{copy("Market")}</h1>
          <MarketSortFilterTrigger display={display} />
        </div>
        <div className="pack-link">
          <DrawCost id="market-draw-cost" display={display} rentReturns={rentReturns} />
          <img src="/gacha/pack.webp" alt="" width="36" height="48" />
          <div>
            <b>{PACK_NAME}</b>
            <small id="market-left">—</small>
          </div>
          <a
            className="btn btn-primary"
            data-free-draw=""
            aria-describedby="market-draw-cost"
            data-locale-path="/"
            href={display.linkedLocale ? "/?lang=" + display.locale + "#m-action" : "/#m-action"}
          >
            {copy("Draw now")}
          </a>
        </div>
      </header>
      <small id="market-fresh" role="status" />
      <CoinGrid market display={display} first={first} />
      <a
        className="btn btn-secondary"
        data-locale-path="/trade-demo"
        href={"/trade-demo?lang=" + display.locale}
      >
        {copy("Try a demo trade")}
      </a>
    </section>
  )
}
