import { env } from "cloudflare:workers"

import { ticketPriceJpy } from "../worker/quote"
import { coinName } from "./edition/coin-name"
import { poolOdds } from "./gacha/prizes"
import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
import { assets } from "./inventory/metadata"

// Coins, tiers and demo values are fixed, so the whole prize pool is in the first HTML. Only what the chain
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
  const coins = odds.tiers.flatMap((tier) =>
    tier.designs.flatMap((design) =>
      design.serials.map((serial) => ({
        serial,
        design,
        tier,
        path: `/?coin=${String(serial).padStart(2, "0")}`,
      })),
    ),
  )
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
              src="/inventory/images/owl.webp"
              srcSet="/images/coins/owl-376.webp 376w, /images/coins/owl-480.webp 480w, /inventory/images/owl.webp 600w"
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
                {copy("Checking inventory…")}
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
                  <b className="sk">—</b>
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
            {coins.map(({ serial, design, tier, path }) => (
              <li key={serial}>
                <a
                  href={path + (display.linkedLocale ? `&lang=${display.locale}` : "")}
                  data-locale-path={path}
                  className="prize"
                  data-serial={serial}
                  data-tier={design.tier}
                >
                  <span className="tier-label">{tier.name}</span>
                  <span className="prize-img">
                    <img
                      src={`/inventory/images/${design.image}`}
                      srcSet={`/images/coins/${design.id}-320.webp 320w, /inventory/images/${design.image} 600w`}
                      sizes="(max-width: 767px) 34vw, 140px"
                      alt=""
                      width="320"
                      height="320"
                      loading="lazy"
                      decoding="async"
                    />
                  </span>
                  <span className="prize-name">{coinName(serial)}</span>
                  <span className="prize-row">
                    <span className="prize-left sk">{copy("Checking…")}</span>
                    <b>{price(design.valueJpy, true)}</b>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
