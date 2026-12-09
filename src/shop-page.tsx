import { clusters, coins, serialOf, type Coin, type Cluster } from "./catalog"
import { LiveControls } from "./live-controls"

export type Series = "v1" | "v2"
export type ShopPageProps = { path: string; cluster: Cluster; series: Series }

const titles: Record<string, string> = {
  "/": "Draw one of 100 coins",
  "/coins": "Gallery",
  "/draw": "Draw a coin",
  "/portfolio": "Portfolio",
  "/activity": "Activity",
  "/pay": "Pay with a Solana token",
}
export function pageTitle(path: string, series: Series = "v2") {
  if (path === "/shop") return series === "v1" ? "Edition V1 draw" : "Edition V2 NFT draw"
  if (path === "/demo") return series === "v1" ? "Edition V1 records" : "Edition V2 records"
  return (
    titles[path] ??
    coins.find((c) => path === "/shop/" + c.id)?.english ??
    (/^\/coins\/(\d{1,3})$/.test(path) ? "Coin #" + path.split("/").pop() : "Page not found")
  )
}
export function ShopPage({ path, cluster, series }: ShopPageProps) {
  const network = clusters[cluster]
  const params = new URLSearchParams()
  if (cluster === "testnet") params.set("cluster", cluster)
  if (series === "v1") params.set("series", series)
  const suffix = params.size ? "?" + params : ""
  const legacyHref = (p: string) => p + suffix
  const coin = coins.find((c) => path === "/shop/" + c.id)
  const legacy = path === "/shop" || path === "/demo" || path === "/pay" || !!coin
  const active = path.startsWith("/coins/") ? "/coins" : path
  const coinArt = (item: Coin) => (
    <div className={`art ${item.theme}`}>
      <img
        src={`/images/stream-${item.id}.webp`}
        alt={`Illustrative photo of the ${item.english} fictional coin`}
        width="512"
        height="512"
      />
    </div>
  )
  const archived = (
    <p className="devnet-note">
      Earlier edition, kept for reference. The current edition is{" "}
      <a className="text-link" href="/coins">
        Edition V3: 100 pre-minted coins
      </a>
      .
    </p>
  )

  function legacyShop() {
    const v2 = series === "v2"
    return (
      <>
        {archived}
        <section className="intro">
          <div>
            <p className="eyebrow">
              {v2 ? "EDITION V2 · NFT MINTED ON DRAW" : "EDITION V1 · WHOLE-COIN ASSIGNMENT"}
            </p>
            <h1>{v2 ? "Free NFT draw" : "Free coin draw"}</h1>
            <p>
              {v2
                ? "Each draw picks one of 32 fictional coins and mints it as a Metaplex Core NFT to your wallet."
                : "Each draw assigns one whole fictional coin from a stock of 32 to your wallet."}
            </p>
          </div>
          <a className="text-link" href={legacyHref("/demo")}>
            Draw records <span aria-hidden="true">↗</span>
          </a>
        </section>
        <div className="stage">
          <section className="machine" aria-labelledby="machine-title">
            <h2 id="machine-title">Draw once</h2>
            <div id="machine"></div>
          </section>
          <section className="mine" aria-labelledby="mine-title">
            <h2 id="mine-title">Your draws</h2>
            <div id="mine"></div>
          </section>
        </div>
        <section aria-labelledby="lineup-title">
          <div className="section-head">
            <h2 id="lineup-title">Designs in this draw</h2>
            <p>Three designs, 32 coins in total. A drawn coin leaves the stock.</p>
          </div>
          <div id="lineup" className="catalogue"></div>
        </section>
      </>
    )
  }
  function legacyRecords() {
    return (
      <>
        {archived}
        <a className="back" href={legacyHref("/shop")}>
          ← Back to the draw
        </a>
        <section className="intro">
          <div>
            <p className="eyebrow">DRAW RECORDS</p>
            <h1>Draw records</h1>
            <p>
              {series === "v2"
                ? `NFTs minted by Edition V2 on ${network.label}, with their receipts and current owners.`
                : `Every draw and transaction recorded in the Edition V1 inventory account on ${network.label}.`}
            </p>
          </div>
        </section>
        <section className="receipt" aria-label="Draw records">
          <div id="ledger"></div>
        </section>
      </>
    )
  }
  function legacyCoinPage(item: Coin) {
    return (
      <>
        {archived}
        <a className="back" href={legacyHref("/shop")}>
          ← Back to the draw
        </a>
        <article className="detail">
          <div className="plate">
            <span className="specimen">SPECIMEN / {item.number}</span>
            {coinArt(item)}
          </div>
          <div className="details">
            <p className="eyebrow">{item.english.toUpperCase()}</p>
            <h1>{item.english}</h1>
            <p>{item.description}</p>
            <dl>
              <div>
                <dt>Serials</dt>
                <dd>
                  {serialOf(item.first)} – {serialOf(item.last)}
                </dd>
              </div>
              <div>
                <dt>Motif</dt>
                <dd>{item.motif}</dd>
              </div>
              <div>
                <dt>Type</dt>
                <dd>Fictional coin specimen (nothing is shipped)</dd>
              </div>
              <div>
                <dt>Left</dt>
                <dd id="coin-left" data-coin={item.id}>
                  Loading…
                </dd>
              </div>
            </dl>
            <a className="btn-primary" href={legacyHref("/shop")}>
              Draw for free
            </a>
          </div>
        </article>
      </>
    )
  }
  function legacyPay() {
    return (
      <>
        <section className="intro">
          <div>
            <p className="eyebrow">PAID TICKET · SOLANA DEVNET</p>
            <h1>Pay ¥500 with any token</h1>
            <p>
              One ticket has a fixed price in Japanese yen. Pick a Solana token you hold: the page
              turns the live CoinGecko price into the amount to pay and checks that the token is
              safe to pay with before you draw.
            </p>
          </div>
          <a className="btn-secondary" href="/draw">
            Free draw
          </a>
        </section>
        <p className="devnet-note">
          {cluster === "devnet"
            ? "This runs on Solana Devnet. You can actually pay with Devnet SOL and Devnet USDC; prices and liquidity come from CoinGecko’s Solana mainnet data. No real money moves."
            : "Paid tickets work on Solana Devnet only."}{" "}
          This ticket draws from the earlier V2 paid edition, which mints the coin when you draw.
          The pre-minted prize pool, with drop rates and expected value, is on the{" "}
          <a className="text-link" href="/draw">
            draw page
          </a>
          .
        </p>
        <div className="stage">
          <section className="machine" aria-labelledby="machine-title">
            <h2 id="machine-title">Buy one ticket and draw</h2>
            <div id="machine"></div>
          </section>
          <section className="mine" aria-labelledby="mine-title">
            <h2 id="mine-title">Draws with this ticket</h2>
            <div id="mine"></div>
          </section>
        </div>
        <aside className="method">
          <div>
            <p className="eyebrow">HOW IT WORKS</p>
            <h2>Priced in yen, paid in tokens.</h2>
          </div>
          <div>
            <p>
              The server reads the yen price across exchanges and the price and depth of Solana DEX
              pools from CoinGecko. If the two prices disagree too much or the pools are too thin,
              it does not quote. The server signs the quote (amount, recipient, your wallet,
              expiry), and payment and draw settle together in one transaction.
            </p>
          </div>
        </aside>
      </>
    )
  }

  return (
    <div id="app">
      <header className="site-header">
        <div className="bar">
          <a href="/" className="brand" aria-label="Luster home">
            <img
              src="/brand/lockup-ink.svg"
              alt="Luster"
              width="116"
              height="26"
              className="lockup"
            />
            <img
              src="/brand/mark-ink.svg"
              alt=""
              width="28"
              height="28"
              className="mark"
              aria-hidden="true"
            />
          </a>
          <nav aria-label="Main">
            {[
              ["/draw", "Draw"],
              ["/coins", "Gallery"],
              ["/portfolio", "Portfolio"],
              ["/activity", "Activity"],
              ["/pay", "Pay with tokens"],
            ].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className={active === href ? "active" : ""}
                aria-current={active === href ? "page" : undefined}
              >
                {label}
              </a>
            ))}
          </nav>
          <span className="network" title="All transactions use Solana Devnet test tokens">
            <i aria-hidden="true" />
            {legacy && cluster === "testnet" ? "TESTNET" : "DEVNET"}
          </span>
          <div className="account" />
        </div>
      </header>
      <main id="content" tabIndex={-1}>
        {path === "/shop" ? (
          legacyShop()
        ) : path === "/demo" ? (
          legacyRecords()
        ) : path === "/pay" ? (
          legacyPay()
        ) : coin ? (
          legacyCoinPage(coin)
        ) : pageTitle(path) === "Page not found" ? (
          <div className="empty">
            <p className="eyebrow">404</p>
            <h1>Page not found</h1>
            <a className="btn-primary" href="/coins">
              Open the gallery
            </a>
          </div>
        ) : null}
      </main>
      <footer>
        <div className="footer-in">
          <div>
            <img src="/brand/lockup-ink.svg" alt="Luster" width="92" height="21" />
            <p>
              A Solana Devnet demo with fictional coins. Test tokens only: no real payment, no
              physical coins, no value, no buy-back.
            </p>
          </div>
          <div className="switches">
            <p className="eyebrow">EARLIER EDITIONS</p>
            <div className="cluster-links">
              <a href="/shop">V2 NFT draw</a>
              <a href="/shop?series=v1">V1 whole-coin draw</a>
              <a href="/demo">V2 records</a>
              <a href="/shop?cluster=testnet&series=v1">Testnet</a>
            </div>
            <p className="fine">© Luster Finance</p>
          </div>
        </div>
      </footer>
      <LiveControls path={path} cluster={cluster} series={series} suffix={suffix} />
    </div>
  )
}
