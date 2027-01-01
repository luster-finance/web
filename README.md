# web

## Gacha, Market, Profile and the trade demo

https://testnet.luster.finance (Solana Devnet). The interface supports English, Japanese, Simplified Chinese and Korean. It follows the Luster design system ([docs/DESIGN.md](docs/DESIGN.md)).

| Page        | What it holds                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`         | **Gacha**: the machine (expected value, drop rates, the price of a draw and its network cost, one "Draw now" button, the reveal), the prize pool and a ticker of recent pulls. |
| `/market`   | Individual coins with indexed pool status and metadata filters.                                                                                                                |
| `/coins/NN` | The published coin’s serial, holder, traits and history, with a link to the draw.                                                                                              |
| `/profile`  | **Profile**: the signed-in wallet, the coins it holds and the pulls made in this browser.                                                                                      |

From the Market prize pool, open `/trade-demo` to list and buy coin #79 as two fictional collectors. The listing and sale history stay in the browser tab. A demo purchase requires no wallet and does not add a coin to Profile.

Gacha and Profile use sheets for coin details and for a draw's result with its proof.

**Coin detail** (`src/edition/coin-sheet.ts`, LUS-48). In reading order, the selected NFT's image is followed by its tier and holder, name, gacha value, one action, the price chart, then Details, Proof and Activity behind tabs. A coin still in the pool offers "Draw for a chance". The action appears when the index confirms that the coin is in the prize pool.

**Price chart** (`src/edition/price-chart.ts`): a step line with 7D / 30D / All, the gacha's declared value as a dashed reference, and a crosshair that reads out the price under the pointer. It draws whatever `priceHistory(serial)` in `src/market/prices.ts` returns (`PriceHistory`: currency, source, declared value, points oldest first). Today that is a generated demo series, labelled "Demo data, not real sales" in the chart; when the index serves sales history (LUS-47), only the body of `priceHistory` changes.

Retired addresses answer `301` (`redirectTarget` in `src/routes.ts`, applied in `src/proxy.ts`):

| Old address                                 | Now                                                                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `/draw`, `/coins`, `/activity`              | `/`                                                                                                                                          |
| `/pay`                                      | `/market`                                                                                                                                    |
| `/coins/NN`                                 | `/?coin=NN` (Market with that coin's sheet open). `/coins/NN` is the `external_url` of the published V3 metadata, so it must keep resolving. |
| `/portfolio`                                | `/profile`                                                                                                                                   |
| `/shop`, `/shop/<design>`, `/demo` (V1, V2) | `/`. The V1 and V2 pages were removed.                                                                                                       |

Both pages are indexable, each with its own title, description, canonical URL and social card; the sitemap lists the two of them. Crawlers are excluded from the API. The Worker sends quote and index responses with `Cache-Control: no-store`.

**No layout shift.** The server renders both pages at their final size: the prize pool (designs, tiers and demo values are fixed data) is in the first HTML, and every value that arrives later (coins left, expected value, drop rates, recent pulls, the account button, the wallet card, the first row of coins) has a placeholder (`.sk`) of the same size. Sheets open in the top layer. Fonts swap from fallbacks with matched metrics, and only Geist is preloaded: preloading both fonts can delay the first paint of pages such as Market by several seconds in macOS WebKit on a slow connection. `e2e/routes.spec.ts` loads both pages on a throttled phone and desktop and fails on any layout shift above 0.01.

- **Collection**: 100 Metaplex Core assets, pre-minted into the pool of the draw program. The program ID is in `src/contracts/clusters.json`, and a test compares it with the IDL of the SDK in `src/contracts/idl/sdk`. Metadata: `public/inventory/` ([format](docs/inventory.md)). `public/inventory/v3/` holds the coins of the earlier program and stays published.
- **Gacha** (`src/market-page.tsx`, `src/edition/market.ts`, `src/edition/machine.ts`; earlier spec in `docs/specs/gacha-redesign.md`): the prize pool by tier, live drop rates and the expected value of one draw, then the reveal and the result with its proof. Drop rates come from the pool’s on-chain availability bitmap (every coin left is equally likely). Tiers and yen values are demo data in `src/gacha/prizes.ts`.
- **Draw** (`src/gacha/purchase.ts`, `src/gacha/purchase-chain.ts`): a press reads whether the pool takes a purchase and what it costs, gets a signed quote for the price in `src/gacha/draw-price.json`, and asks the wallet for one signature. The signature and its expiry are saved before the transaction is sent, so a reload, a lost connection or another tab follows the same purchase and never signs twice. The settlement Worker finishes the draw. The page reads the finalized ticket through the SDK, replays the proof, and shows the coin. A draw that is not completed in time returns its price.
- **Index** (`worker/v3/`): an event-backed, persistent index in Cloudflare D1 (`INDEX_DB`). Each run re-reads all 100 asset accounts and the pool, so ownership and escrow availability equal chain state at the reported slot, then pulls new signatures for the pool and the collection from saved cursors and stores every transaction as an event and every Core transfer with its previous owner. In production it runs on a one-minute cron and on `POST /api/v3/refresh`; ordinary browsing reads the stored snapshot and its age, and rereads while a run is in progress. When an update is already scheduled or recent, the API can return the stored snapshot. After a confirmed draw, the browser reads the available snapshot and follows up for the next one when needed. Plain reads never start a run in production (only `bun run dev`, which has no cron, starts one from a stale read). One run at a time (D1 lease). The owner read is one `getMultipleAccounts` call committed on its own; history follows at most 4 transactions per run, so a rate-limited history read never holds back ownership. The index reads transactions up to version 1. One that every RPC reports as newer is stored as an event of kind `unsupported-version` and can be [read again later](docs/TECHNOLOGY.md#設定とデータ). Successful API answers carry the index slot, age, history backlog and update status; Market shows the age and flags a delayed index. Production needs `V3_RPC_URLS` (Cloudflare secret, comma-separated, tried in order): `api.devnet.solana.com` and `devnet.rpcpool.com` refuse Cloudflare Workers, and keyless OnFinality rate-limits cron runs.
  - `GET /api/v3/inventory?page&limit&status=all|escrow|claimed&owner=` · `GET /api/v3/assets/:serial` (with ownership history) · `GET /api/v3/tx/:signature` · `GET /api/v3/events` · `POST /api/v3/refresh`
  - `bun run dev` and `bun run start` serve the same API with a local D1 database persisted by Wrangler. Their index reads Devnet only through the `V3_RPC_URLS` you put in `.env`. Without it the lists stay empty and the server's log says what to set.
- **Sign-in**: Privy (`src/privy-provider.ts`) shows email, Google, Phantom, Solflare, and More options for other Solana wallets. To add a method after enabling it in the Privy dashboard, update `loginMethodsAndOrder.primary`. Privy creates an embedded Solana wallet used on Devnet. `?signer=injected` signs with a Wallet Standard wallet instead, for automated runs with a dedicated test key.
  The browser selects the public app on `https://testnet.luster.finance` and the check app on other origins when Privy runs. Add any new public origin to `privyAppId` in [`src/privy-app.ts`](src/privy-app.ts).
- **Real Devnet purchase**: `DRAW_BUYER=<public address> DRAW_SIGNER='{"cwd":"...","command":["..."]}' BASE_URL=<site> bunx playwright test purchase.devnet --project=desktop-chromium` declines once, buys once, and writes `shots/purchase-devnet/purchase.json`. `DRAW_EXPECT=won` is the default. Set `DRAW_EXPECT=refund` for a scheduled refund drill. The report records the observed outcome, ticket, signatures asked for and price, with the change in balance and the slots until settlement for a win or amounts and elapsed time for a refund. If the test fails after approval, `purchase-failure.json` records the purchase signature, ticket and observed stages. The signer receives one unsigned transaction in base64 on standard input and returns the signed one.
  For a refund, the test checks the buyer's credit in the finalized payout transaction. It adds back the payout fee if the buyer paid it and records any credit above the price separately. Verifying the credit normally takes one public RPC request and at most three, with 4 and 11 seconds between attempts. If the credit cannot be verified, the failure report marks it `unverified`.
  Use a fresh `DRAW_OUT` for each run. An existing empty directory is fine. If it already holds `purchase.json`, `purchase-failure.json`, or `result.png`, the test stops before opening the page or asking for a signature.

## Commands

Use Node 24+ and Bun 1.4.4. Install dependencies with `bun install --frozen-lockfile`. The prepare script installs Lefthook. See [the repository layout](docs/STRUCTURE.md) and [runtime configuration](docs/TECHNOLOGY.md).

```sh
bun install
bun run dev            # http://localhost:5173
bun run check          # format, lint, typecheck and unit tests
bun run deploy:dry     # build vinext and package the Worker locally
bun run build --mode pr-preview  # build the isolated, read-only PR preview
bun run start          # preview the built Worker (default http://localhost:4173)
bunx playwright install chromium
bun run test:e2e       # build and start a local Worker for headless checks
node e2e/serve.ts --port 4173  # serve the built Worker with the fixed data of the browser tests
BASE_URL=http://127.0.0.1:4173 bun run test:e2e  # use that server
bun e2e/capture-motion.ts http://localhost:4173 <label>  # record page motion: videos and per-frame checks
bun run maps:upload --remote  # register private maps from the current build before a fixed preview
bun run db:prepare --remote  # migrate the index database and check it, before any version upload
bun run release [<40-digit-sha>]  # publish the newest release commit that passed check
bun run release --record-restore <rollout-id> --by '<operator>' --reason '<reason>'  # record a verified manual rollback to the bridge
bun run deploy <previous-deployed-dist> <rollout-dir>  # prepare bridge and next locally
```

Agents verify UI changes and capture evidence with [verify-luster-web](.agents/skills/verify-luster-web/SKILL.md).

Without `BASE_URL`, the route suite starts its own preview on port 5179 and reports an error if that port is occupied. To use a running server, build the current checkout first, start `node e2e/serve.ts` and specify the URL explicitly. The browser tests that CI requires read fixed data, and [a request to any other address fails the test](docs/TECHNOLOGY.md#検証). The route suite needs no wallet and sends nothing. The suite that sends real Devnet transactions (`purchase.devnet`) runs only when asked, with a test buyer whose key stays in another program; each run takes one coin of the shared stock.

To test wallet reloads with simulated Privy and wallet connections, install Playwright's Chromium and WebKit, then build and start the fixture Worker in one terminal. Run the Playwright command in a second terminal. The tests stop at the signature request and send no transaction.

```sh
bunx playwright install chromium webkit
bun run build --mode wallet-reload
node e2e/serve.ts --port 5179
```

```sh
WALLET_RELOAD_E2E=1 BASE_URL=http://127.0.0.1:5179 bunx playwright test wallet-reload.spec.ts --project='desktop-*'
```

See [Web PR previews](docs/PR-PREVIEW.md) for the approved upload and PR comment.
See [Testnet deployment](docs/DEPLOYMENT.md) for release setup, holds and recovery.

Web 専用 GA4 の [イベントと検証手順](docs/analytics.md)。独立したフレーム Worker は `bun run build:analytics-frame` でビルドする。

### Design review

`CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH=scripts/design-review/wrangler.pack.jsonc bunx vite build --mode design-review` でウォレットを使わない確認用 Worker をビルドする。`bun run start` で開き、`/design-review` から各状態を選ぶ。署名・送信はできず、テスト残高と抽選例を表示する。`/?review=fanfare&tier=grail&lang=ja` では、「はじめる」を押すと、当選の演出を音付きで等級ごとに繰り返し見られる。通常の `bun run build` はライブデータを使う。

開封のブラウザテストは、このビルドを `node e2e/serve.ts --port 4173` で起動してから `BASE_URL=http://127.0.0.1:4173 DESIGN_REVIEW_URL=http://127.0.0.1:4173 bunx playwright test opening.spec.ts` で実行する。
