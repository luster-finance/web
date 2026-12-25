import type { CSSProperties } from "react"

import { ByRentReturn } from "./by-rent-return"
import { CoinGrid } from "./coin-grid"
import { DrawCost } from "./draw-cost"
import { marketDepartureScript } from "./edition/market-departure-entry"
import { drawPrice } from "./gacha/draw-price"
import { poolOdds } from "./gacha/prizes"
import { solAmount } from "./gacha/purchase-view"
import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"
import { assets, PACK_NAME } from "./inventory/v3"

// Designs, tiers and demo values are fixed, so the whole prize pool is in the first HTML. Only what the chain
// decides (coins left, drop rates, expected value, recent pulls, the signed-in wallet) arrives later, into
// placeholders (`.sk`) that already have the final size.
const odds = poolOdds(assets.map((a) => a.serial))
export function MarketPage({
  display,
  first,
  rentReturns,
}: {
  display: Display
  first?: number
  rentReturns: boolean
}) {
  const { copy, attrs, price } = labels(display)
  const lamports = drawPrice()
  const amount = lamports === null ? "—" : solAmount(lamports)
  return (
    <div className="market">
      {/* The result sheet copies this row. React cannot hydrate the content of a <template>. */}
      <div hidden>
        <DrawCost id="result-draw-cost-source" display={display} rentReturns={rentReturns} />
      </div>
      <div className="market-grid">
        <section className="machine" aria-labelledby="machine-title">
          <div id="m-stage" className="stage">
            <img src="/gacha/pack.webp" alt="" width="800" height="1067" fetchPriority="high" />
            {/* The opening screen shows the still pack only; the page brings its loop. */}
            {first === undefined && (
              <video muted autoPlay loop playsInline preload="none" aria-hidden="true">
                <source
                  media="(prefers-reduced-motion: no-preference)"
                  src="/gacha/idle-loop-4x5.mp4"
                  type="video/mp4"
                />
              </video>
            )}
          </div>
          <h1 id="machine-title">{PACK_NAME}</h1>
          <dl className="gacha-stats">
            <div>
              <dt>{copy("Per draw")}</dt>
              <dd
                id="m-price"
                className="sol-price"
                style={{ "--characters": amount.length } as CSSProperties}
              >
                <b>{amount}</b> {lamports !== null && <small>SOL</small>}
              </dd>
            </div>
            <div>
              <dt>{copy("Left")}</dt>
              <dd id="m-left">—</dd>
              <dd className="stock-meter" aria-hidden="true" />
            </div>
            <div>
              {/* The owner's word: "EV" in every language; screen readers hear the full term. */}
              <dt>
                <span aria-hidden="true">EV</span>
                <span className="sr-only">{copy("Expected value")}</span>
              </dt>
              <dd id="m-ev">—</dd>
            </div>
          </dl>
          <div id="m-action" className="action">
            <dl className="network-cost">
              <dt>
                <ByRentReturn
                  rentReturns={rentReturns}
                  returned={
                    <>
                      {copy("purchase.networkCosts")}
                      <wbr />
                      <span className="rent-return-detail">
                        {copy("purchase.rentReturnedLater")}
                      </span>
                    </>
                  }
                  kept={copy("+ Network costs (non-refundable)")}
                />
              </dt>
              <dd>
                <span className="sk" aria-hidden="true">
                  {copy("≈0.003 SOL")}
                </span>
              </dd>
            </dl>
            {/* The settled button, which draws nothing until the page's module takes over. */}
            <button
              type="button"
              className="btn btn-primary btn-draw"
              data-look="draw"
              aria-disabled="true"
            >
              {copy("Draw now")}
            </button>
            <p className="sr-only" role="status" />
          </div>
          <details className="odds">
            <summary {...attrs({ "aria-label": "Drop rates" })}>
              {odds.tiers.map((tier) => (
                <span
                  className="tier-label"
                  key={tier.id}
                  data-tier={tier.id}
                  data-legend={tier.id}
                >
                  —
                </span>
              ))}
              <span className="odds-chevron" aria-hidden="true" />
              <span className="odd-meter" aria-hidden="true">
                {odds.tiers.map((t) => (
                  <i data-share={t.id} data-tier={t.id} key={t.id} />
                ))}
              </span>
            </summary>
            <ul>
              {odds.tiers.map((tier) => (
                <li key={tier.id} data-rate={tier.id} data-tier={tier.id}>
                  <span className="tier-label">{copy(tier.name)}</span>
                  <span className="rate-range">
                    {price(tier.minJpy)}
                    {tier.minJpy !== tier.maxJpy && <>–{price(tier.maxJpy)}</>}
                  </span>
                  <span className="rate-bar" aria-hidden="true">
                    <i />
                  </span>
                  <b>—</b>
                </li>
              ))}
            </ul>
          </details>
          <p id="m-fresh" className="machine-foot" role="status" />
        </section>
        <section className="pool" aria-labelledby="pool-title">
          {first === undefined && (
            <script dangerouslySetInnerHTML={{ __html: marketDepartureScript }} />
          )}
          <h2 className="sr-only" id="pool-title">
            {copy("Prize pool")}
          </h2>
          <section className="ticker" {...attrs({ "aria-label": "Recent pulls" })}>
            <ul id="m-recent" className="pulls">
              {Array.from({ length: 6 }, (_, i) => (
                <li key={i} className="pull sk" />
              ))}
            </ul>
          </section>
          <CoinGrid display={display} first={first} />
          <p className="fine">{copy("Prize values are for demo purposes")}</p>
        </section>
      </div>
    </div>
  )
}

export function DrawBar({ display, rentReturns }: { display: Display; rentReturns: boolean }) {
  const { copy } = labels(display)
  return (
    <div className="draw-bar" id="draw-bar" hidden>
      <DrawCost id="bar-draw-cost" display={display} rentReturns={rentReturns} />
      <img src="/gacha/pack.webp" width="36" height="48" alt="" />
      {/* The button fills the bar, so its longest label keeps one line. */}
      <b className="sr-only">{PACK_NAME}</b>
      <button
        type="button"
        className="btn btn-primary"
        data-look="draw"
        aria-disabled="true"
        aria-describedby="bar-draw-cost"
      >
        {copy("Draw now")}
      </button>
    </div>
  )
}
