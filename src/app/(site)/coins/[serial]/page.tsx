import { notFound } from "next/navigation"

import { prizeOf } from "../../../../gacha/prizes"
import { labels } from "../../../../i18n/labels"
import { requestDisplay } from "../../../../i18n/server"
import { asset, coinDisplayName, SIZE } from "../../../../inventory/v3"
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
  const { tier, design } = prizeOf(coin.serial)
  const d = await requestDisplay(),
    { copy } = labels(d)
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
        <div className="coin-view" data-tier={tier}>
          <div className="coin-media">
            <div className="coin-photo">
              <img
                width="600"
                height="600"
                src={`/inventory/v3/images/${design.image}`}
                srcSet={`/images/coins/${design.id}-320.webp 320w, /inventory/v3/images/${design.image} 600w`}
                sizes="(max-width: 767px) 240px, 360px"
                alt={`${design.name}, illustrative photo of a fictional coin`}
                data-transition-coin={coin.serial}
              />
            </div>
          </div>
          <div className="coin-info">
            <h1>{coinDisplayName(coin)}</h1>
          </div>
        </div>
      </div>
    </Screen>
  )
}
