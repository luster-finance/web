import { prizeOf, tiers } from "./gacha/prizes"
import { labels } from "./i18n/labels"
import { message } from "./i18n/messages"
import type { Display } from "./i18n/server"
import { assets, coinPath } from "./inventory/v3"

const coins = assets
  .map((coin) => ({ coin, prize: prizeOf(coin.serial) }))
  .sort((a, b) => b.prize.valueJpy - a.prize.valueJpy || a.coin.serial - b.coin.serial)

export function CoinGrid({ display, market = false }: { display: Display; market?: boolean }) {
  const { copy, price, attrs } = labels(display)
  return (
    <>
      <div className="coin-filters" aria-label={market ? "Market" : "Tier"}>
        {(market
          ? [
              { id: "", name: "All coins" },
              { id: "pool", name: "In gacha" },
              { id: "drawn", name: "Drawn" },
            ]
          : [{ id: "", name: "All coins" }, ...tiers]
        ).map(({ id, name }) => (
          <button type="button" key={id} className="chip" data-filter={id} aria-pressed={!id}>
            {copy(name)}
          </button>
        ))}
        {market && (
          <div className="catalog-tools">
            <button
              type="button"
              data-market-panel=""
              aria-expanded="false"
              aria-controls="market-filter-fields"
              {...attrs({ "aria-label": "Filters" })}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 7h7m4 0h7M3 17h3m4 0h11" />
                <circle cx="12" cy="7" r="2" />
                <circle cx="8" cy="17" r="2" />
              </svg>
            </button>
            <button
              type="button"
              data-market-panel=""
              aria-expanded="false"
              aria-controls="market-order"
              {...attrs({ "aria-label": "Sort" })}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4" />
              </svg>
            </button>
          </div>
        )}
      </div>
      {market && (
        <div id="market-filter-fields" className="market-filters" hidden>
          <div className="controls">
            {(["metal", "culture", "period"] as const).map((key) => (
              <label key={key}>
                {copy({ metal: "Metal", culture: "Style", period: "Period" }[key])}
                <select
                  data-market-filter={key}
                  {...attrs({
                    "aria-label": { metal: "Metal", culture: "Style", period: "Period" }[key],
                  })}
                >
                  <option value="" data-copy="All coins">
                    {message("All coins", display.locale)}
                  </option>
                  {[...new Set(assets.map((coin) => coin[key]))].map((value) => (
                    <option key={value} value={value} data-copy={value}>
                      {message(value, display.locale)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>
      )}
      {market && (
        <div id="market-order" hidden>
          <label>
            {copy("Sort")}{" "}
            <select id="market-sort">
              {(
                [
                  ["descending", "Highest demo value"],
                  ["ascending", "Lowest demo value"],
                  ["serial", "Coin number"],
                ] as const
              ).map(([id, text]) => (
                <option key={id} value={id} data-copy={text}>
                  {message(text, display.locale)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <ul className="prizes">
        {coins.map(({ coin, prize }) => (
          <li key={coin.serial}>
            <a
              href={coinPath(coin.serial) + (display.linkedLocale ? "?lang=" + display.locale : "")}
              data-locale-path={coinPath(coin.serial)}
              className="prize"
              data-serial={coin.serial}
              data-value={prize.valueJpy}
              data-tier={prize.tier}
              data-design={coin.design}
              data-metal={coin.metal}
              data-culture={coin.culture}
              data-period={coin.period}
            >
              <span className="prize-img">
                <img
                  src={`/images/coins/${coin.design}-320.webp`}
                  alt=""
                  width="320"
                  height="320"
                  loading="lazy"
                  decoding="async"
                />
              </span>
              <span className="tier-label">{copy(prize.tierName)}</span>
              <span className="prize-name">{coin.name}</span>
              <span className="prize-row">
                <span className="prize-left">
                  {market ? "—" : "#" + String(coin.serial).padStart(2, "0")}
                </span>
                {market ? <b data-pool-odds="" /> : <b>{price(prize.valueJpy, true)}</b>}
              </span>
            </a>
          </li>
        ))}
      </ul>
      <p className="filtered-empty" hidden>
        {copy("No matching coins")}
      </p>
    </>
  )
}
