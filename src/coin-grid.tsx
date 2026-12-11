import { prizeOf, tiers } from "./gacha/prizes"
import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"
import { assets, coinDisplayName, coinPath } from "./inventory/v3"

const coins = assets
  .map((coin) => ({ coin, prize: prizeOf(coin.serial) }))
  .sort((a, b) => b.prize.valueJpy - a.prize.valueJpy || a.coin.serial - b.coin.serial)

export function MarketSortFilterTrigger({ display }: { display: Display }) {
  const { copy, attrs } = labels(display)
  return (
    <button
      type="button"
      id="market-sort-filter"
      aria-controls="market-settings"
      {...attrs({ "aria-label": "Sort & filter" })}
      disabled
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16">
        <path d="M3 7h7m4 0h7M3 17h3m4 0h11" />
        <circle cx="12" cy="7" r="2" />
        <circle cx="8" cy="17" r="2" />
      </svg>
      <span className="sort-filter-trigger-label">{copy("Sort & filter")}</span>
      <span data-sort-filter-count="" aria-hidden="true" hidden />
    </button>
  )
}

export function CoinGrid({ display, market = false }: { display: Display; market?: boolean }) {
  const { copy, price } = labels(display)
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
          <button
            type="button"
            key={id}
            className="chip"
            data-filter={id}
            aria-pressed={!id}
            disabled={market}
          >
            {copy(name)}
          </button>
        ))}
      </div>
      {market && (
        <div id="market-filter-fields" className="market-filters" hidden>
          <fieldset>
            <legend>{copy("Sort")}</legend>
            {(
              [
                ["descending", "Highest demo value"],
                ["ascending", "Lowest demo value"],
                ["serial", "Coin number"],
              ] as const
            ).map(([id, text]) => (
              <label key={id}>
                <input
                  type="radio"
                  name="market-sort"
                  value={id}
                  defaultChecked={id === "descending"}
                />
                {copy(text)}
              </label>
            ))}
          </fieldset>
          <div className="market-facets">
            {(["metal", "culture", "period"] as const).map((key) => (
              <fieldset key={key} data-market-filter={key}>
                <legend>{copy({ metal: "Metal", culture: "Style", period: "Period" }[key])}</legend>
                {[...new Set(assets.map((coin) => coin[key]))].map((value) => (
                  <label key={value}>
                    <input type="checkbox" value={value} />
                    {copy(value)}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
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
                  data-transition-coin={market ? coin.serial : undefined}
                />
              </span>
              <span className="tier-label">{copy(prize.tierName)}</span>
              <span className="prize-name">{coinDisplayName(coin)}</span>
              <span className="prize-row">
                <span className="prize-left">{market ? "—" : ""}</span>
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
