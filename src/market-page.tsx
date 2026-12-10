import { env } from "cloudflare:workers"

import { ticketPriceJpy } from "../worker/quote"
import { poolOdds } from "./gacha/prizes"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { assets } from "./inventory/v3"

// Designs, tiers and demo values are fixed, so the whole prize pool is in the first HTML. Only what the chain
// decides (coins left, drop rates, expected value, recent pulls, the signed-in wallet) arrives later, into
// placeholders (`.sk`) that already have the final size.
const odds = poolOdds(assets.map((a) => a.serial))
export async function MarketPage() {
  const display = await requestDisplay()
  const { copy, attrs, price } = labels(display)
  let ticket: number | null = null
  try {
    ticket = ticketPriceJpy(env)
  } catch {
    /* Pay config explains an invalid ticket. */
  }
  const designs = odds.tiers.flatMap((tier) => tier.designs.map((design) => ({ design, tier })))
  return (
    <div className="market">
      <section className="ticker" {...attrs({ "aria-label": "Recent pulls" })}>
        <p className="ticker-label">
          <i aria-hidden="true" />
          {copy("Recent pulls")}
        </p>
        <ul id="m-recent" className="pulls">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="pull sk" />
          ))}
        </ul>
      </section>
      <div className="market-grid">
        <section className="machine" aria-labelledby="machine-title">
          <div id="m-stage" className="stage">
            <img
              className="stage-coin"
              src="/inventory/v3/images/owl.webp"
              srcSet="/images/coins/owl-376.webp 376w, /images/coins/owl-480.webp 480w, /inventory/v3/images/owl.webp 600w"
              sizes="188px"
              {...attrs({ alt: "Illustrative photo of the fictional Owl coin" })}
              width="600"
              height="600"
              fetchPriority="high"
            />
          </div>
          <div className="machine-head">
            <div>
              <h1 id="machine-title">{copy("Coin gacha")}</h1>
              <p id="m-left" className="sk">
                {copy("100 of 100 coins left")}
              </p>
            </div>
            <p className="ev">
              <b id="m-ev" className="sk" />
              <span>{copy("expected per draw")}</span>
            </p>
          </div>
          <fieldset className="tickets">
            <legend className="sr-only">{copy("Ticket")}</legend>
            <label>
              <input type="radio" name="ticket" value="free" defaultChecked />
              <b>{copy("Free")}</b>
              <small>{copy("Devnet test SOL")}</small>
            </label>
            <label>
              <input type="radio" name="ticket" value="token" />
              <b id="ticket-price">{ticket === null ? "—" : price(ticket)}</b>
              <small>{copy("Any Solana token")}</small>
            </label>
          </fieldset>
          <div id="m-action" className="action">
            <span className="sk sk-button" />
            <div className="status" />
          </div>
          <section className="odds" aria-labelledby="odds-title">
            <h2 id="odds-title">{copy("Drop rates")}</h2>
            <ul>
              {odds.tiers.map((tier) => (
                <li key={tier.id} data-rate={tier.id} data-tier={tier.id}>
                  <span className="tier-label">{tier.name}</span>
                  <span className="rate-range">
                    {price(tier.minJpy)}
                    {tier.minJpy !== tier.maxJpy && <>–{price(tier.maxJpy)}</>}
                  </span>
                  <span className="rate-bar" aria-hidden="true">
                    <i />
                  </span>
                  <b className="sk">10.0%</b>
                </li>
              ))}
            </ul>
          </section>
          <p className="machine-foot">
            <button type="button" className="link-button" id="m-how">
              {copy("How a draw is decided")}
            </button>
            <span id="m-fresh" className="fresh" role="status" />
          </p>
        </section>
        <section className="pool" aria-labelledby="pool-title">
          <div className="pool-head">
            <h2 id="pool-title">{copy("Prize pool")}</h2>
            <p>{copy("Prize values are for demo purposes")}</p>
            {env.TRADE_DEMO === "true" && (
              <a
                className="btn btn-secondary small"
                data-locale-path="/trade-demo"
                href={"/trade-demo?lang=" + display.locale}
              >
                {copy("Try a demo trade")}
              </a>
            )}
          </div>
          <ul className="prizes">
            {designs.map(({ design, tier }) => (
              <li key={design.id}>
                <button
                  type="button"
                  className="prize"
                  data-design={design.id}
                  data-tier={design.tier}
                >
                  <span className="tier-label">{tier.name}</span>
                  <span className="prize-img">
                    <img
                      src={`/inventory/v3/images/${design.image}`}
                      srcSet={`/images/coins/${design.id}-320.webp 320w, /inventory/v3/images/${design.image} 600w`}
                      sizes="(max-width: 767px) 34vw, 140px"
                      alt=""
                      width="320"
                      height="320"
                      loading="lazy"
                      decoding="async"
                    />
                  </span>
                  <span className="prize-name">{design.name}</span>
                  <span className="prize-row">
                    <span className="prize-left sk">{copy("10 of 10 left")}</span>
                    <b>{price(design.valueJpy, true)}</b>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
