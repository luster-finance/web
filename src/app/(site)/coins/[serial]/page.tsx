import { notFound } from "next/navigation"

import { DrawCost } from "../../../../draw-cost"
import { coinDetails, coinTabs } from "../../../../edition/coin-details"
import { coinPhotoProps } from "../../../../edition/coin-photo"
import photoEntry from "../../../../edition/coin-photo-entry.ts?raw"
import { freeDrawIntentScript } from "../../../../edition/free-draw-intent"
import { prizeOf } from "../../../../gacha/prizes"
import { requestRentReturn } from "../../../../gacha/rent-return.server"
import { labels } from "../../../../i18n/labels"
import { fiat } from "../../../../i18n/preferences"
import { requestDisplay } from "../../../../i18n/server"
import { asset, coinDisplayName, PACK_NAME, SIZE } from "../../../../inventory/v3"
import { metadataFor } from "../../../../routes"
import { Screen } from "../../../../site"

type Props = { params: Promise<{ serial: string }> }
async function coinRoute({ params }: Props) {
  const { serial } = await params
  const n = Number(serial)
  if (!/^\d{1,3}$/.test(serial) || n < 1 || n > SIZE) notFound()
  return { coin: asset(n), path: `/coins/${serial}` as `/coins/${number}` }
}
export async function generateMetadata(props: Props) {
  return metadataFor((await coinRoute(props)).path, (await requestDisplay()).locale)
}
export default async function Page(props: Props) {
  const { coin, path } = await coinRoute(props)
  const d = await requestDisplay(),
    { copy, attrs } = labels(d)
  const prize = prizeOf(coin.serial)
  const photo = coinPhotoProps(coin)
  return (
    <Screen path={path}>
      <a
        className="back-link"
        data-locale-path="/market"
        href={d.linkedLocale ? "/market?lang=" + d.locale : "/market"}
      >
        ← {copy("Market")}
      </a>
      <div id="coin-page" data-serial={coin.serial}>
        <div className="coin-view" data-tier={prize.tier}>
          <div className="coin-media">
            <div className="coin-photo">
              <script dangerouslySetInnerHTML={{ __html: photoEntry }} />
              <img {...photo} {...attrs({ alt: photo.alt })} />
            </div>
          </div>
          <div className="coin-info">
            <div className="coin-top">
              <span className="tier-label" data-tier={prize.tier}>
                {copy(prize.tierName)}
              </span>
              <p className="chip-status">
                <span className="sk">{copy("In the pool")}</span>
              </p>
            </div>
            <h1>{coinDisplayName(coin)}</h1>
            <p className="coin-kind">
              {copy(coin.metal)}{" "}
              {copy(d.locale === "en" ? coin.denomination.toLowerCase() : coin.denomination)}
            </p>
            <p className="coin-price">
              <b data-jpy={prize.valueJpy}>{fiat(prize.valueJpy, "JPY", d, d.rates)}</b>
              {copy("gacha value, demo")}
            </p>
            <div className="pack-link">
              <DrawCost id="coin-draw-cost" display={d} rentReturns={await requestRentReturn()} />
              <img src="/gacha/pack.webp" width={36} height={48} alt="" />
              <b>{PACK_NAME}</b>
              <script dangerouslySetInnerHTML={{ __html: freeDrawIntentScript }} />
              <a
                className="btn btn-primary"
                href={d.linkedLocale ? "/?lang=" + d.locale : "/"}
                data-locale-path="/"
                data-free-draw=""
                aria-describedby="coin-draw-cost"
              >
                {copy("Draw now")}
              </a>
            </div>
            <div className="chart-slot">
              <div className="chart sk" aria-hidden="true" />
            </div>
            {/* The coin module makes these tabs work. If it added them, the page would grow after Back or Forward had
                restored its position. */}
            <div className="tabs-row" role="tablist">
              {coinTabs.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  className="tab"
                  aria-selected={index === 0}
                  aria-disabled="true"
                >
                  {copy(name)}
                </button>
              ))}
            </div>
            <div className="coin-panel" role="tabpanel">
              <dl className="tiles">
                {coinDetails(coin).map(([label, value]) => (
                  <div key={label} className="tile">
                    <dt>{copy(label)}</dt>
                    <dd>{copy(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      </div>
    </Screen>
  )
}
