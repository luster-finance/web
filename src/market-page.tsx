import { env } from "cloudflare:workers"

import { ticketPriceJpy } from "../worker/quote"
import { CoinGrid } from "./coin-grid"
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
  return (
    <div className="market">
      <div className="market-grid">
        <section className="machine" aria-labelledby="machine-title">
          <div id="m-stage" className="stage">
            <img src="/gacha/pack.webp" alt="" width="800" height="1067" fetchPriority="high" />
            <video muted autoPlay loop playsInline preload="none" aria-hidden="true">
              <source
                media="(prefers-reduced-motion: no-preference)"
                src="/gacha/idle-loop-4x5.mp4"
                type="video/mp4"
              />
            </video>
          </div>
          <h1 id="machine-title">{copy("Demo Edition")}</h1>
          <dl className="gacha-stats">
            <div>
              <dt>{copy("Per draw")}</dt>
              <dd id="m-price">{copy("Free")}</dd>
            </div>
            <div>
              <dt>{copy("Left")}</dt>
              <dd id="m-left">—</dd>
              <dd className="stock-meter" aria-hidden="true" />
            </div>
            <div>
              <dt>{copy("Expected")}</dt>
              <dd id="m-ev">—</dd>
            </div>
          </dl>
          <div className="action-row">
            {" "}
            <div id="m-action" className="action">
              <span className="sk sk-button" />
              <div className="status" />
            </div>
            <button
              id="m-how"
              className="fair-button"
              {...attrs({ "aria-label": "How a draw is decided" })}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z" />
                <path d="m8.5 11.5 2.5 2.5 4.5-5" />
              </svg>
            </button>
          </div>
          <div className="ticket-choice">
            <label>
              <input id="free" type="checkbox" role="switch" defaultChecked />
              <span className="switch-track" />
              {copy("Free on Devnet")}
            </label>
            <span className="fine">
              {copy("Ticket")} <b id="ticket-price">{ticket === null ? "—" : price(ticket)}</b>
            </span>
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
          <p className="machine-foot">
            <button type="button" className="link-button" id="m-guide">
              {copy("How Luster works")}
            </button>

            <span id="m-fresh" className="fresh" role="status" />
          </p>
        </section>
        <section className="pool" aria-labelledby="pool-title">
          <h2 className="sr-only" id="pool-title">
            {copy("Prize pool")}
          </h2>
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
          <CoinGrid display={display} />
          <p className="fine">{copy("Prize values are for demo purposes")}</p>
        </section>
      </div>
      <div className="draw-bar" id="draw-bar" hidden>
        <img src="/gacha/pack.webp" width="40" height="54" alt="" />
        <b>{copy("Demo Edition")}</b>
        <button type="button" className="btn btn-primary" disabled>
          {copy("Loading…")}
        </button>
      </div>
    </div>
  )
}
