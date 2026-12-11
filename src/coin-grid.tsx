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
      </div>
      {market && (
        <details className="market-filters">
          <summary>{copy("Filters")}</summary>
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
        </details>
      )}
      <ul className="prizes">
        {coins.map(({ coin, prize }) => (
          <li key={coin.serial}>
            <a
              href={coinPath(coin.serial) + (display.linkedLocale ? "?lang=" + display.locale : "")}
              data-locale-path={coinPath(coin.serial)}
              className="prize"
              data-serial={coin.serial}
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
