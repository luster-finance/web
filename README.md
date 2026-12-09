# web

## Edition V3: 100 pre-minted coins, drawn whole (LUS-36)

`/` · `/coins` · `/coins/NN` · `/draw` · `/portfolio` · `/activity` on https://testnet.luster.finance (Solana Devnet). The whole UI is in English and follows the Luster design system (`luster-finance/lp` `docs/DESIGN.md`: Newsreader, Geist and Geist Mono; Limestone, Ink and Luster Gold; pill controls, 16px cards).

The public Devnet demo is indexable. Page titles and social cards identify the network. Canonical URLs remove wallet and filter parameters, and the sitemap lists the six main routes and all 100 fictional coin pages. Crawlers are excluded from the API. The Worker sends payment and index responses with `Cache-Control: no-store`.

- **Collection**: 100 Metaplex Core assets in `hMA9o44FaF1ZGfzDxFtkRXxnF2CqbLnNemVvKxx42Tr`, pre-minted into the escrow (pool PDA) `EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr` of program `23zgpnQBPdeDgmb4dukJE9zouBhx2JWpVzaEq6TNdUzf`. Metadata: `public/inventory/v3/` (schema in `docs/inventory-v3.md`). Client and IDL are copied from contracts (`src/contracts/inventory-draw.ts`, `src/contracts/idl/inventory_draw.json`).
- **Machine page** (`/draw`, `src/edition/machine.ts`, spec in `docs/specs/gacha-redesign.md`): the prize pool by tier, live drop rates and the expected value of one draw, then the reveal and the result with its proof. Drop rates come from the pool’s on-chain availability bitmap (every coin left is equally likely). Tiers and yen values are demo data in `src/gacha/prizes.ts`. `bun run dev` only: `/draw?preview=sealed|randomness|handover|reveal` shows one beat of the reveal from the recorded first Devnet draw without sending anything.
- **Draw** (`src/edition/draw.ts`): sign one `request` transaction (receipt PDA keyed by wallet and a 16-byte request ID saved before signing, ORAO VRF request). Once ORAO answers, the page settles the FIFO queue head with `nextSettlement` until its own receipt has a serial. It then replays `selectSerial` from the ORAO output, reads the Core owner on chain and waits for the index to record the transfer. A reload resumes the same draw; a retry never requests twice.
- **Index** (`worker/v3/`): an event-backed, persistent index in Cloudflare D1 (`INDEX_DB`). Each run re-reads all 100 asset accounts and the pool, so ownership and escrow availability equal chain state at the reported slot, then pulls new signatures for the pool and the collection from saved cursors and stores every transaction as an event and every Core transfer with its previous owner. In production it runs on a one-minute cron and on `POST /api/v3/refresh`; pages call that endpoint when the index is over a minute old, and the server allows about one run a minute. Plain reads never start a run in production (only `bun run dev`, which has no cron, starts one from a stale read). One run at a time (D1 lease). The owner read is one `getMultipleAccounts` call committed on its own; history follows at most 4 transactions per run, so a rate-limited history read never holds back ownership. Every API answer carries the index slot, age, history backlog, history and run errors, and the pages show them. Production needs `V3_RPC_URLS` (Cloudflare secret, comma-separated, tried in order): `api.devnet.solana.com` and `devnet.rpcpool.com` refuse Cloudflare Workers, and keyless OnFinality rate-limits cron runs.
  - `GET /api/v3/inventory?page&limit&status=all|escrow|claimed&owner=` · `GET /api/v3/assets/:serial` (with ownership history) · `GET /api/v3/tx/:signature` · `GET /api/v3/events` · `POST /api/v3/refresh`
  - `bun run dev` serves the same API with a local D1 database persisted by Wrangler.
- **Sign-in**: Privy (`src/privy.ts`, app `cmxg0cqis00lw0gjtz1oy8b28`, email login; `VITE_PRIVY_LOGIN_METHODS` adds methods once enabled in the Privy dashboard). Privy creates an embedded Solana wallet used on Devnet. `?signer=injected` signs with a Wallet Standard wallet instead, for automated runs with a dedicated test key, and is labelled "direct, not Privy" wherever it shows.
- **Real Devnet run**: `V3_KEYPAIR=<test-only key> BASE_URL=http://localhost:5173 bunx playwright test v3-draw.devnet --project=desktop-chromium` draws one coin and writes the index before and after, both signatures and the receipt to `shots/v3-draw/`.

Earlier editions stay available in English: `/shop` (V2 NFT minted on draw), `/shop?series=v1` (V1 whole-coin assignment), `/demo` (records) and `/pay` (yen-priced ticket paid in Solana tokens, below).

## Pay with any Solana token: a yen-priced gacha ticket (`/pay`)

**Live demo: https://testnet.luster.finance/pay** (Solana Devnet).

Superteam Long Tail · Consumer Apps with CoinGecko data. Built from 2026-12-09 on (branch `feature/lus-35-pay-any-token`).

A gacha ticket has one fixed price in Japanese yen (¥500 by default). The buyer picks a Solana token they already hold. The page then shows, in plain English:

- how much of that token one ticket costs right now,
- whether it is safe to pay with that token: a verdict of _OK_, _caution_ or _cannot pay_, with the reason (for example "trading is thin, so the price can jump" or "the market price and the Solana DEX price disagree by 8%"),
- the deepest Solana pools behind that verdict.

Then one wallet signature pays and draws in a single transaction. The prize is a coin NFT sent to the same wallet. Nobody has to know what slippage, liquidity or an oracle is.

**Verified on Devnet with live CoinGecko data (2026-12-09):** CoinGecko priced SOL at ¥9,737, so the ¥500 ticket cost 0.051351 SOL. That payment and the mint of NFT `Luster Demo Coin V2 Paid #28` to the buyer went through in one transaction: [transaction](https://explorer.solana.com/tx/4LtTxgzdvaCXBQRVbTfpv4n5GAdvxoBu2neFByEbL2ADPouhPkhzaT45HTTpq7r7K4NknwjjjnfhFrM3KxuxSyoW?cluster=devnet) · [NFT](https://explorer.solana.com/address/E94zHD5PGbSmYDKQ2kapaSfX5oYytvLqzk2fvEZWchdE?cluster=devnet).

The same purchase also went through on the public demo at https://testnet.luster.finance/pay: [transaction](https://explorer.solana.com/tx/4pLCu9pZGzeV6uAHHUiYAisbjETF325Wi4ev48uY3tSe168dWhpLakkdXUwnYPEDSFZBFwUms5nva5KH8eQV9b64?cluster=devnet).

![Paid with SOL at a live CoinGecko quote and received the NFT](docs/screenshots/pay-sol-result.png)

| Quote for JUP, with the pools behind the verdict (desktop) | Quote for BONK on a phone, with 14 spam pools ignored          |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| ![JUP quote](docs/screenshots/pay-jup.png)                 | ![BONK quote on a phone](docs/screenshots/pay-bonk-mobile.png) |

### How CoinGecko API is used

CoinGecko data decides both the price and whether a payment is allowed. Every quote is built on the server (`worker/quote.ts`, `worker/coingecko.ts`) from three calls:

| Endpoint                                                                                                         | Used for                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /simple/price?ids=<coin>&vs_currencies=jpy,usd&include_24hr_change=true`                                    | The yen price that sets the amount to pay (rounded up), the JPY/USD rate, and the 24h move                                                 |
| `GET /onchain/simple/networks/solana/token_price/<mint>?include_total_reserve_in_usd=true&include_24hr_vol=true` | The token's price on Solana DEXs, compared with the market price                                                                           |
| `GET /onchain/networks/solana/tokens/<mint>/pools`                                                               | Each pool's reserve, 24h volume and 24h trade count: liquidity is summed from real pools only, and the deepest ones are shown to the buyer |

Solana has many spam pools: they report billions of dollars of "reserve" but see a few hundred trades a day. On 2026-12-09 most of the first page of SOL and USDC pools looked like that, for example `MONERO / SOL` with $1.9B reserve and $3M daily volume. `realPools` in `src/pay/quote.ts` counts a pool only if it traded at least 2% of its reserve and saw at least 500 trades in the last 24 hours. The page tells the buyer how many pools it ignored.

The liquidity check (`assessLiquidity` in `src/pay/quote.ts`) refuses to sign a quote when the token has under $10K of liquidity, when the ticket would be more than 1% of the deepest pool, or when the aggregated price and the Solana DEX price differ by more than 5%. It warns, but still allows payment, when liquidity is under $250K, 24h volume is under $50K, or the price moved more than 15% in 24h. Responses are cached for 60 seconds per URL, so the Demo plan's rate limit is not hit. If CoinGecko still answers 429, the server reuses an answer up to 5 minutes old. The API key is read only by the server and never reaches the browser. The page credits "Price data by CoinGecko" and "On-chain data provided by GeckoTerminal" right under the numbers.

### How Solana is used

- The server signs each quote with ed25519: program, buyer, payment mint, amount, recipient, expiry and a 16-byte request ID, in a fixed 168-byte layout (`encodeQuote` in `src/pay/quote.ts`).
- The browser builds one transaction from two instructions: an Ed25519 signature-verify instruction carrying that quote, then the `draw_paid` instruction of the Luster contracts program (`8CtYxApngpo6GBYEQKibzMZg98wnUBNkS4sMqU5TGvh2` on Devnet; client and IDL copied from contracts into `src/contracts/`). The program checks the quote, then takes the payment: SOL as lamports, or SPL/Token-2022 to the recipient's token account. It then draws one coin from the paid inventory and mints a Metaplex Core NFT to the buyer.
- The program refuses an expired quote. The receipt account is keyed by the request ID, so retrying the same purchase can never charge or mint twice.
- The page checks every field of the quote against what it showed before asking the wallet to sign. It also verifies the returned signature and checks the receipt on chain afterwards.

### Devnet note

The demo runs on Solana Devnet, where real tokens do not exist. On Devnet you can actually pay with SOL (from faucet.solana.com) and Circle's Devnet USDC (from faucet.circle.com). JUP, BONK and WIF show the live quote and liquidity check only. Prices and liquidity always come from CoinGecko's Solana **mainnet** data, and the page says so.

### Run it

```sh
bun install
cp .env.example .env   # set COINGECKO_API_KEY (a free Demo key works: COINGECKO_PLAN=demo)
                       # QUOTE_SIGNING_KEY: solana-keygen new -o signer.json, then paste the JSON array
                       # QUOTE_RECIPIENT and PAID_PROGRAM_ID: see .env.example
bun run dev            # open http://localhost:5173/pay
bun run check          # format, lint, typecheck and unit tests
```

To buy one ticket on Devnet from the command line, run `PAY_KEYPAIR=<test-only key JSON with Devnet SOL> bunx playwright test pay.devnet --project=desktop-chromium`. It opens `/pay` with a test wallet, pays and checks the NFT. Each run uses one coin from the paid inventory.

`bun run dev` serves `/api/pay/*` from the same handler as production (`worker/index.ts`), inside the local Workers runtime. Copy `.env.example` to `.env` for local values.

- **No CoinGecko key:** the page shows what is missing instead of failing.
- **`COINGECKO_PLAN=mock`:** the server uses fixed fake prices, and the page shows a "モック価格" banner.
- **Production:** run `wrangler secret put COINGECKO_API_KEY` and `wrangler secret put QUOTE_SIGNING_KEY` (its public key must be the signer registered in the Devnet config, `7BCqzFYDePXEDMu5rRcAmeqzeLjyzzxvZCfJj96aLe1j`). `PAID_PROGRAM_ID` and `QUOTE_RECIPIENT` are under `vars` in `wrangler.jsonc`, so a deploy from a branch without them breaks `/pay`.

---

Luster の無料コインガチャ（営業デモ）。架空コイン32枚の在庫から、1回につき丸ごと1枚を抽選してウォレットに割り当てます。
公開先は https://testnet.luster.finance です。パラメータなしは Solana Devnet（商談で使う接続先）、`?cluster=testnet` で Testnet（program 配置まで「準備中」）を表示します。以前の `?cluster=devnet` も Devnet のまま開けます。

- `/shop`: 封入候補と残数、無料で1回引く、結果と獲得履歴
- `/shop/<owl|aureus|kanei>`: 図案ごとの残数
- `/demo`: 在庫アカウントに記録された全抽選と最近の取引
- `/pay`: 円建ての有料券を、手持ちの Solana トークンで払って引く（Devnet のみ。上の英語の節を参照）

### Demo V2（Metaplex Core NFT）

**既定は Demo V2 です**（2026-12-09 に Devnet 配置・初期化を確認して切替）。1回の抽選で program `8CtYxApngpo6GBYEQKibzMZg98wnUBNkS4sMqU5TGvh2` が Core NFT を1枚発行します。以前の丸ごと1枚の割当（V1）は `?series=v1` で開けます（例: `/shop?series=v1`、`/demo?series=v1`）。既定は `src/shop-route.tsx` の `series` で決めています。

- 抽選ボタンを押すたびにブラウザで16バイトの request ID を作り、署名前に localStorage（`luster-coin-nft-v2:<cluster>:<program>:<wallet>`）へ保存します。署名の拒否・送信失敗・有効期限切れ・再読み込みのあとは、同じ request ID で再試行します。受領記録の PDA が request ID ごとに決まるため、同じ意図から2枚発行されることはありません。
- 確認後は `readDraw` でシリアル・NFT アドレス・当選者・現在の所有者・メタデータを読み、在庫からそのシリアルが外れていることも照合します。移転済みの NFT は「現在の所有者」を表示します。
- `readInventory` が `null` なら「在庫がまだ初期化されていません」と表示し、抽選ボタンを出しません。
- V1 と Demo V2 は在庫・獲得履歴・localStorage を分けています。

`src/contracts/coin-nft.ts`・`src/contracts/idl/coin_draw.json`・`src/contracts/nft-devnet.json`（Devnet の配置・初期化・抽選の証跡）は contracts の `client/` に基づく TypeScript クライアントと配置データです。

`src/contracts/gacha.ts` と `src/contracts/clusters.json` は [luster-finance/contracts](https://github.com/luster-finance/contracts) の `client/` に基づきます。IDL と配置データを同期し、TypeScript クライアントとテストを更新します。番号1〜32と図案・シリアル（`LUS-DEMO-001`〜）の対応は `src/catalog.ts` で決めています。

## Commands

Use Node 24+ and Bun 1.4.4. Install dependencies with `bun install --frozen-lockfile`. The prepare script installs Lefthook. See [the repository layout](docs/STRUCTURE.md) and [runtime configuration](docs/TECHNOLOGY.md).

```sh
bun install
bun run dev            # http://localhost:5173
bun run check          # format, lint, typecheck and unit tests
bun run deploy:dry     # build vinext and package the Worker locally
bun run start          # preview the built Worker (default http://localhost:4173)
bunx playwright install chromium
BASE_URL=http://localhost:4173 bun run test:e2e  # headless checks against the preview
bun run e2e:local <luster_gacha.so> [coin_draw.so]   # local validator (Agave 4.4+ for sBPF v3), desktop Chromium + iPhone WebKit
BASE_URL=https://testnet.luster.finance bunx playwright test gacha.live            # Devnet
BASE_URL=https://testnet.luster.finance LIVE_CLUSTER=testnet bunx playwright test gacha.live
bun run deploy         # Cloudflare Worker luster-testnet -> testnet.luster.finance
```

Demo V2 の live テストは `BASE_URL=https://testnet.luster.finance bunx playwright test nft.live` です。`LIVE_NFT_DRAW=1 LIVE_KEYPAIR=<テスト専用鍵>` で NFT を1枚発行し、`readDraw` で所有者を照合します。

実取引を伴う live テスト（`LIVE_DRAW=1 LIVE_KEYPAIR=<テスト専用鍵>`）は共有在庫を1枚使います。テスト専用の鍵とテスト用 SOL 以外は使わないでください。
