import { notFound } from "next/navigation"

import { labels } from "../../../i18n/labels"
import { requestDisplay } from "../../../i18n/server"
import { asset, coinDisplayName, SIZE } from "../../../inventory/v3"
import { metadataFor } from "../../../routes"
import { Site } from "../../../site"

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
    { copy } = labels(d)
  return (
    <Site path={path}>
      <a
        className="back-link"
        data-locale-path="/market"
        href={d.linkedLocale ? "/market?lang=" + d.locale : "/market"}
      >
        ← {copy("Market")}
      </a>
      <div id="coin-page" data-serial={coin.serial}>
        <h1>{coinDisplayName(coin)}</h1>
        <img
          width="320"
          height="320"
          src={`/images/coins/${coin.design}-320.webp`}
          alt=""
          data-transition-coin={coin.serial}
        />
      </div>
    </Site>
  )
}
