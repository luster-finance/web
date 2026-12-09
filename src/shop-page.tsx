import type { ReactNode } from "react"

import { clusters, coins, serialOf, type Coin, type Cluster } from "./catalog"
import { LiveControls } from "./live-controls"

export type Series = "v1" | "v2"
export type ShopPageProps = { path: string; cluster: Cluster; series: Series }

export function pageTitle(path: string) {
  if (path === "/" || path === "/shop") return "無料コインガチャ"
  if (path === "/demo") return "抽選記録"
  if (path === "/pay") return "円で買うガチャ券"
  return coins.find((item) => path === "/shop/" + item.id)?.name ?? "ページが見つかりません"
}
export function ShopPage({ path, cluster, series }: ShopPageProps) {
  const network = clusters[cluster],
    isV2 = series === "v2"
  const query = (c: Cluster, s: Series) => {
    const params = new URLSearchParams()
    if (c === "testnet") params.set("cluster", c)
    if (s === "v1") params.set("series", s)
    return params.size ? "?" + params : ""
  }
  const suffix = query(cluster, series)
  const link = (path: string, name: ReactNode, cls = "") => (
    <a className={cls} href={path + suffix}>
      {name}
    </a>
  )
  const arrow = <span aria-hidden="true">↗</span>
  const seriesLabel = isV2 ? "Demo V2 NFT" : "旧ガチャ V1"
  const coinArt = (item: Coin) => (
    <div className={"art " + item.theme}>
      <img
        src={"/images/stream-" + item.id + ".webp"}
        alt={item.motif + "の架空コイン"}
        width={512}
        height={512}
      />
    </div>
  )
  const isShop = path === "/" || path === "/shop",
    isDemo = path === "/demo",
    isPay = path === "/pay"
  const coin = coins.find((item) => path === "/shop/" + item.id)
  const title = pageTitle(path)
  const aboutV2 = (
    <>
      <aside className="method">
        <div>
          <p className="eyebrow">ABOUT DEMO V2</p>
          <h2>引いたら、NFTを1枚。</h2>
        </div>
        <div>
          <p>
            Demo V2 は、架空コイン32枚の在庫から1回につき1枚を抽選し、Metaplex Core の NFT
            としてウォレットに発行します。抽選ごとにブラウザで作る番号（request
            ID）で受領記録を作るため、同じ抽選を再試行しても二重には発行されません。代金はかからず、必要なのはテストSOLの手数料と
            NFT アカウントの作成費だけです。これまでのガチャ（V1）とは在庫も獲得履歴も別です。
          </p>
          {link("/demo", "発行記録を見る →", "text-link")}
        </div>
      </aside>
    </>
  )
  const about = isV2 ? (
    aboutV2
  ) : (
    <>
      <aside className="method">
        <div>
          <p className="eyebrow">ABOUT THIS DEMO</p>
          <h2>引いたら、丸ごと1枚。</h2>
        </div>
        <div>
          <p>
            架空コイン32枚の在庫から、1回につき1枚をまるごと抽選してウォレットに割り当てます。同じコインが二人に当たることはなく、在庫がなくなれば完売です。代金はかからず、必要なのはテストSOLのネットワーク手数料だけです。
          </p>
          {link("/demo", "抽選記録を見る →", "text-link")}
        </div>
      </aside>
    </>
  )

  function gacha() {
    const lead = isV2
      ? "架空コインの Demo V2 在庫から、1回につき1枚を NFT として受け取れます。"
      : "架空コインの在庫から、1回につき丸ごと1枚を引けます。"
    return (
      <>
        <section className="intro">
          <div>
            <p className="eyebrow">FREE COIN GACHA{isV2 ? " · DEMO V2" : ""}</p>
            <h1>
              無料コインガチャ<span className="dot">.</span>
            </h1>
            <p>{lead}</p>
          </div>
          {link("/demo", <>抽選記録 {arrow}</>, "text-link")}
        </section>
        <div className="stage">
          <section className="machine" aria-labelledby="machine-title">
            <h2 id="machine-title">1回引く</h2>
            <div id="machine"></div>
          </section>
          <section className="mine" aria-labelledby="mine-title">
            <h2 id="mine-title">{isV2 ? "獲得履歴（Demo V2）" : "獲得履歴"}</h2>
            <div id="mine"></div>
          </section>
        </div>
        <section aria-labelledby="lineup-title">
          <div className="section-head">
            <h2 id="lineup-title">封入候補</h2>
            <p>3種類の図案、合計32枚。引かれたコインは在庫から外れます。</p>
          </div>
          <div id="lineup" className="catalogue"></div>
        </section>
        {about}
      </>
    )
  }

  function detail(item: Coin) {
    return (
      <>
        {link("/shop", "← ガチャに戻る", "back")}
        <article className="detail">
          <div className="plate">
            <span className="specimen">SPECIMEN / {item.number}</span>
            {coinArt(item)}
          </div>
          <div className="details">
            <p className="eyebrow">{item.english.toUpperCase()}</p>
            <h1>{item.name}</h1>
            <p>{item.description}</p>
            <dl>
              <div>
                <dt>シリアル</dt>
                <dd>
                  {serialOf(item.first)} – {serialOf(item.last)}
                </dd>
              </div>
              <div>
                <dt>図案</dt>
                <dd>{item.motif}</dd>
              </div>
              <div>
                <dt>種別</dt>
                <dd>架空のコイン見本（実物の配送なし）</dd>
              </div>
              <div>
                <dt>残数</dt>
                <dd id="coin-left" data-coin={item.id}>
                  読み込み中…
                </dd>
              </div>
            </dl>
            {link("/shop", "無料ガチャで引く →", "cta")}
          </div>
        </article>
      </>
    )
  }

  // The paid ticket lives on its own page and keeps the free gacha above unchanged.
  function payPage() {
    return (
      <>
        <section className="intro">
          <div>
            <p className="eyebrow">PAID TICKET · PAY WITH ANY SOLANA TOKEN</p>
            <h1>
              円で買う、ガチャ券<span className="dot">.</span>
            </h1>
            <p>
              1回の値段は円で決まっています。手持ちの Solana トークンを選ぶと、CoinGecko
              の最新の値段から払う量を計算し、そのトークンで払って大丈夫かを確かめてから引けます。
            </p>
          </div>
          {link("/shop", <>無料ガチャ {arrow}</>, "text-link")}
        </section>
        <p className="devnet-note">
          {cluster === "devnet"
            ? "これは Solana Devnet のデモです。実際に払えるのはテスト用の SOL と Devnet USDC で、値段と流動性は Solana メインネットの CoinGecko データを使っています。本物のお金は動きません。"
            : "有料の券は今のところ Solana Devnet だけで使えます。"}
        </p>
        <div className="stage">
          <section className="machine" aria-labelledby="machine-title">
            <h2 id="machine-title">券を1枚買って引く</h2>
            <div id="machine"></div>
          </section>
          <section className="mine" aria-labelledby="mine-title">
            <h2 id="mine-title">この券で引いた記録</h2>
            <div id="mine"></div>
          </section>
        </div>
        <aside className="method">
          <div>
            <p className="eyebrow">HOW IT WORKS</p>
            <h2>値段は円、払うのはトークン。</h2>
          </div>
          <div>
            <p>
              サーバーが CoinGecko から、取引所全体の円建ての値段と、Solana
              上の取引所での値段・取引の場の大きさを取ります。2つの値段が大きく食い違うときや、取引の場が小さすぎるときは、見積りを出しません。見積り（払う量・受取先・あなたのウォレット・有効期限）はサーバーが署名し、支払いと抽選は1つの取引でまとめて確定します。
            </p>
          </div>
        </aside>
      </>
    )
  }

  function records() {
    return (
      <>
        {link("/shop", "← ガチャに戻る", "back")}
        <section className="intro">
          <div>
            <p className="eyebrow">DRAW RECORD</p>
            <h1>
              抽選記録<span className="dot">.</span>
            </h1>
            <p>
              {isV2
                ? `${network.label} 上の Demo V2 で発行された NFT と、その受領記録・現在の所有者です。`
                : `${network.label} 上の在庫アカウントに記録された、すべての抽選結果と取引です。`}
            </p>
          </div>
        </section>
        <section className="receipt" aria-label="抽選記録">
          <div id="ledger"></div>
        </section>
        {about}
      </>
    )
  }

  return (
    <>
      <div id="app">
        <header>
          <div className="bar">
            {link(
              "/",
              <img src="/images/luster.svg" alt="Luster" width={130} height={24} />,
              "brand",
            )}
            <nav aria-label="主要メニュー">
              {link("/shop", "ガチャ", isShop || coin ? "active" : "")}
              {link("/demo", "抽選記録", isDemo ? "active" : "")}
              {link("/pay", "円で買う", isPay ? "active" : "")}
            </nav>
            <span className="network">
              <i></i>
              {network.label}
              {seriesLabel && <small>{seriesLabel}</small>}
            </span>
          </div>
        </header>
        <main id="content">
          {isShop ? (
            gacha()
          ) : isPay ? (
            payPage()
          ) : isDemo ? (
            records()
          ) : coin ? (
            detail(coin)
          ) : (
            <>
              <h1>{title}</h1>
              {link("/shop", "ガチャに戻る")}
            </>
          )}
        </main>
        <footer>
          <div className="footer-in">
            <div>
              <b>Luster</b>
              <p>
                架空のコインを使った無料のテスト環境です。代金の受け取り、現物の保管・配送、買い戻しは行いません。
              </p>
            </div>
            <div className="switches">
              <div className="cluster-links" aria-label="接続先">
                <span>接続先</span>
                <a
                  href={`${path}${query("devnet", series)}`}
                  aria-current={cluster === "devnet" || undefined}
                >
                  Devnet
                </a>
                <a
                  href={`${path}${query("testnet", series)}`}
                  aria-current={cluster === "testnet" || undefined}
                >
                  Testnet
                </a>
              </div>
              <div className="cluster-links" aria-label="ガチャの版">
                <span>版</span>
                <a href={`${path}${query(cluster, "v1")}`} aria-current={!isV2 || undefined}>
                  V1 割当
                </a>
                <a href={`${path}${query(cluster, "v2")}`} aria-current={isV2 || undefined}>
                  Demo V2 NFT
                </a>
              </div>
            </div>
          </div>
        </footer>
      </div>
      <LiveControls path={path} cluster={cluster} series={series} suffix={suffix} />
    </>
  )
}
