# web

## Two pages: Market and Profile (LUS-46)

https://testnet.luster.finance (Solana Devnet). The whole UI is in English and follows the Luster design system (`luster-finance/lp` `docs/DESIGN.md`: Newsreader, Geist and Geist Mono; Limestone, Ink and Luster Gold; pill controls, 16px cards).

| Page       | What it holds                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`        | **Market**: the machine (expected value, drop rates, one draw button, the reveal), the ticket choice (free on Devnet, or ¥500 paid with any Solana token), the prize pool and recent pulls. |
| `/profile` | **Profile**: the signed-in wallet, the Edition V3 coins it holds and the pulls made in this browser.                                                                                        |

Everything else is a sheet on one of those pages: a coin (its ten serials, owner and history), the draw result with its proof, the token payment and how a draw is decided.

**Coin detail** (`src/edition/coin-sheet.ts`). Order of reading: the coin (large image, its ten serials underneath), tier and holder, name, price, the actions, the price chart, then Details, Offers, Proof and Activity behind tabs. A coin still in the pool offers "Draw for a chance". A drawn coin shows the marketplace actions; they stay disabled ("Trading opens soon") until trading is enabled for the deployment.

**Price chart** (`src/edition/price-chart.ts`): a step line with 7D / 30D / All, the gacha's declared value as a dashed reference, and a crosshair that reads out the price under the pointer. With the indexer configured it draws the coin's settled sales in SOL (`salesHistory` in `src/market/prices.ts`) and the declared value of its machine when the machine publishes one in SOL. Without the indexer it draws the generated demo series, labelled "Demo data, not real sales".

## Live data and marketplace (LUS-44, LUS-49)

Both are off in production until the programs are deployed (LUS-52) and the indexer is hosted. With nothing configured the site behaves as before: it reads the D1 index and shows the disabled marketplace slot.

| Worker setting                                          | Effect                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INDEXER_URL`                                           | The same read API (`/api/v3/*`) is answered from the [Luster indexer](https://github.com/luster-finance/contracts/tree/main/indexer) instead of D1, and `GET /api/live/stream` passes its SSE feed to the page. Optional `INDEXER_TOKEN` (secret) is sent as a bearer token. |
| `MARKETPLACE_ENABLED=true` and `MARKETPLACE_PROGRAM_ID` | Trading is on. Needs `INDEXER_URL`.                                                                                                                                                                                                                                          |

**Live feed** (`worker/indexer/client.ts`, `worker/v3/live.ts`, `worker/live/stream.ts`, `src/live/feed.ts`). A page reads a snapshot, opens the feed at the snapshot's cursor and refetches what it shows when a change arrives: stock, drop rates, expected value and recent pulls on Market, coins, listings, offers and trades on Profile, and the open coin sheet. A dropped connection resumes with `Last-Event-ID`; a refused one is retried with backoff at the last cursor; `reset` (cursor outside the indexer's replay window, or an indexer restart) reopens at the tail and re-reads. Measured on a local validator, from the sender seeing its transaction confirmed to the change being in another visitor's DOM: [median 277 ms, maximum 781 ms over ten changes](docs/screenshots/lus-49/review/refinements/market.txt).

**Trading** (`src/contracts/marketplace.ts`, `src/market/`, `src/edition/trade-sheet.ts`, `worker/market/api.ts`). Escrowed listings, buy now and item offers in SOL, on the marketplace program of [contracts](https://github.com/luster-finance/contracts/blob/main/docs/MARKETPLACE.md).

- Coin sheet: Buy now and Make offer for a visitor; List for sale, Edit price, Delist and Accept offer for the holder. Each opens one dialog that lists what moves (price, marketplace fee, creator royalty, what the seller receives) before the wallet is asked to sign, then follows the transaction to a confirmed result or a plain reason.
- The split is the program's floor arithmetic (`src/market/fees.ts`) on the fee and royalties read from the chain. Before signing, the order is read again from the chain and compared with what was shown; the program enforces the same price and minimum proceeds.
- Market: each design's card carries its cheapest listing as a chip and opens on that coin; listed serials are marked in the sheet.
- Profile: Listings, Offers (received and made) and Activity (trades above pulls) appear as tabs.

**Local chain.** `scripts/localnet.ts` starts a validator with the built programs of a contracts checkout, seeds the 100-coin pool, settles a few draws, initializes the market and starts the indexer. It needs Agave 4.4.2 or newer (`SOLANA_TEST_VALIDATOR` names the binary if the one on `PATH` is older).

The fixture checks the pinned SHA-256 hashes of `core-release.so` and `orao.so` before starting. Place these binaries in the contracts checkout's `.demo/nft/` or the web checkout's `.local/`.

```sh
# Terminal 1: keep the local services running.
CONTRACTS_DIR=../contracts bun run localnet
# Terminal 2: keep the site running.
CLOUDFLARE_INCLUDE_PROCESS_ENV=true INDEXER_URL=http://127.0.0.1:19059 MARKETPLACE_ENABLED=true \
  MARKETPLACE_PROGRAM_ID=3cRDTSe3vLkKkGvfG9Rid8cTsPh5kFT6JzAaYCGgH6m4 \
  V3_RPC_URLS=http://127.0.0.1:18999 VITE_SOLANA_RPC=http://127.0.0.1:18999 bun run dev --port 5180
# Terminal 3
BASE_URL=http://127.0.0.1:5180 bun run test:e2e:market
```

If a fixture stops abruptly, its state file can survive. Inspect only the process ID and loopback endpoints with `jq '{pid, rpc, indexer}' .local/localnet.json`. Check the recorded process with `ps -p <pid>` and both recorded ports with `lsof -nP -iTCP:<port> -sTCP:LISTEN`. Older state files omit the process ID. Once the previous fixture and its services have stopped, move its state file into a private backup directory before restarting. To start independently while another fixture is active or its ownership is unclear, choose two unused ports and a new state path, for example `LOCALNET_STATE="$(mktemp -d)/localnet.json"`. Export the same state path for Playwright along with the new URLs.

`e2e/market.localnet.spec.ts` lists, buys, offers, accepts, reprices, delists and cancels through the page with two test wallets, checks the lamports that moved, the live update on a second page, the resume after a dropped feed and layout shift with trading on. It never talks to Devnet. Run it against a build (`VITE_SOLANA_RPC=… bun run build`, then `bun run start` with the same settings) for the layout-shift check: the unbundled dev server is too slow under its throttling. For flags-off local testing, omit the marketplace and indexer settings, retain both loopback RPC overrides, and use a fresh local D1 database. The fallback index reads from the Worker’s V3_RPC_URLS.

![Coin detail before and after](docs/screenshots/lus-49/desktop-detail-buyer-before-after.webp)

Retired addresses answer `301` (`redirectTarget` in `src/routes.ts`, applied in `src/proxy.ts`):

| Old address                                 | Now                                                                                                                                          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `/draw`, `/coins`, `/activity`              | `/`                                                                                                                                          |
| `/pay`                                      | `/?pay=1` (Market with the token payment sheet open)                                                                                         |
| `/coins/NN`                                 | `/?coin=NN` (Market with that coin's sheet open). `/coins/NN` is the `external_url` of the published V3 metadata, so it must keep resolving. |
| `/portfolio`                                | `/profile`                                                                                                                                   |
| `/shop`, `/shop/<design>`, `/demo` (V1, V2) | `/`. The V1 and V2 free-draw pages were removed; their contract clients stay in `src/contracts/`.                                            |

Both pages are indexable, each with its own title, description, canonical URL and social card; the sitemap lists the two of them. Crawlers are excluded from the API. The Worker sends payment and index responses with `Cache-Control: no-store`.

**No layout shift.** The server renders both pages at their final size: the prize pool (designs, tiers and demo values are fixed data) is in the first HTML, and every value that arrives later (coins left, expected value, drop rates, recent pulls, the account button, the wallet card, the first row of coins) has a placeholder (`.sk`) of the same size. Sheets open in the top layer. Fonts are preloaded and swap from fallbacks with matched metrics. `e2e/routes.spec.ts` loads both pages on a throttled phone and desktop and fails on any layout shift above 0.01.

- **Collection**: 100 Metaplex Core assets in `hMA9o44FaF1ZGfzDxFtkRXxnF2CqbLnNemVvKxx42Tr`, pre-minted into the escrow (pool PDA) `EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr` of program `23zgpnQBPdeDgmb4dukJE9zouBhx2JWpVzaEq6TNdUzf`. Metadata: `public/inventory/v3/` (schema in `docs/inventory-v3.md`). Client and IDL are copied from contracts (`src/contracts/inventory-draw.ts`, `src/contracts/idl/inventory_draw.json`).
- **Market** (`src/market-page.tsx`, `src/edition/market.ts`, `src/edition/machine.ts`; earlier spec in `docs/specs/gacha-redesign.md`): the prize pool by tier, live drop rates and the expected value of one draw, then the reveal and the result with its proof. With the indexer, Market reads published odds, ticket currency and declared values. An optional `INDEXER_MACHINE_ID` selects a weighted machine for display. Its registry positions are tier-local, so the site matches Edition coins by asset address. New draws are unavailable while showing weighted odds. Without the indexer, the Edition bitmap supplies uniform probabilities and the yen values are labelled demo data. `bun run dev` only: `/?preview=sealed|randomness|handover|reveal` shows one beat of the reveal from the recorded first Devnet draw without sending anything.
- **Draw** (`src/edition/market.ts`): sign one `request` transaction (receipt PDA keyed by wallet and a 16-byte request ID saved before signing, ORAO VRF request). Once ORAO answers, the page settles the FIFO queue head with `nextSettlement` until its own receipt has a serial. It then replays `selectSerial` from the ORAO output, reads the Core owner on chain and waits for the index to record the transfer. A reload resumes the same draw; a retry never requests twice.
- **Index** (`worker/v3/`): an event-backed, persistent index in Cloudflare D1 (`INDEX_DB`). Each run re-reads all 100 asset accounts and the pool, so ownership and escrow availability equal chain state at the reported slot, then pulls new signatures for the pool and the collection from saved cursors and stores every transaction as an event and every Core transfer with its previous owner. In production it runs on a one-minute cron and on `POST /api/v3/refresh`; only an explicit refresh or a settled draw requests a run. After an upstream failure, refresh returns HTTP 502 for 45 seconds before it can retry. Browsing reads the last snapshot, including its age. Plain reads never start a run in production (only `bun run dev`, which has no cron, starts one from a stale read). One run at a time (D1 lease). The owner read is one `getMultipleAccounts` call committed on its own; history follows at most 4 transactions per run, so a rate-limited history read never holds back ownership. Every API answer carries the index slot, age, history backlog, history and run errors; Market shows the age and flags a delayed index. Production needs `V3_RPC_URLS` (Cloudflare secret, comma-separated, tried in order): `api.devnet.solana.com` and `devnet.rpcpool.com` refuse Cloudflare Workers, and keyless OnFinality rate-limits cron runs.
  - `GET /api/v3/inventory?page&limit&status=all|escrow|claimed&owner=` · `GET /api/v3/assets/:serial` (with ownership history) · `GET /api/v3/tx/:signature` · `GET /api/v3/events` · `POST /api/v3/refresh`
  - `bun run dev` serves the same API with a local D1 database persisted by Wrangler.
- **Sign-in**: Privy (`src/privy.ts`, app `cmxg0cqis00lw0gjtz1oy8b28`, email login; `VITE_PRIVY_LOGIN_METHODS` adds methods once enabled in the Privy dashboard). Privy creates an embedded Solana wallet used on Devnet. `?signer=injected` signs with a Wallet Standard wallet instead, for automated runs with a dedicated test key, and is labelled "direct, not Privy" wherever it shows.
- **Real Devnet run**: `V3_KEYPAIR=<test-only key> BASE_URL=http://localhost:5173 bunx playwright test v3-draw.devnet --project=desktop-chromium` draws one coin and writes the index before and after, both signatures and the receipt to `shots/v3-draw/`.

## Pay with any Solana token: a yen-priced gacha ticket

**Live demo: https://testnet.luster.finance/?pay=1** (Solana Devnet; on Market choose the ¥500 ticket, then “Pay ¥500 with a token”. The earlier address `/pay` redirects there).

Superteam Long Tail · Consumer Apps with CoinGecko data. Built from 2026-12-09 on (branch `feature/lus-35-pay-any-token`).

A gacha ticket has one fixed price in Japanese yen (¥500 by default). The buyer picks a Solana token they already hold. The page then shows, in plain English:

- how much of that token one ticket costs right now,
- whether it is safe to pay with that token: a verdict of _OK_, _caution_ or _cannot pay_, with the reason (for example "trading is thin, so the price can jump" or "the market price and the Solana DEX price disagree by 8%"),
- the deepest Solana pools behind that verdict.

Then one wallet signature pays and draws in a single transaction. The prize is a coin NFT sent to the same wallet. Nobody has to know what slippage, liquidity or an oracle is.

**Verified on Devnet with live CoinGecko data (2026-12-09):** CoinGecko priced SOL at ¥9,737, so the ¥500 ticket cost 0.051351 SOL. That payment and the mint of NFT `Luster Demo Coin V2 Paid #28` to the buyer went through in one transaction: [transaction](https://explorer.solana.com/tx/4LtTxgzdvaCXBQRVbTfpv4n5GAdvxoBu2neFByEbL2ADPouhPkhzaT45HTTpq7r7K4NknwjjjnfhFrM3KxuxSyoW?cluster=devnet) · [NFT](https://explorer.solana.com/address/E94zHD5PGbSmYDKQ2kapaSfX5oYytvLqzk2fvEZWchdE?cluster=devnet).

The same purchase also went through on the public demo (then at `/pay`): [transaction](https://explorer.solana.com/tx/4pLCu9pZGzeV6uAHHUiYAisbjETF325Wi4ev48uY3tSe168dWhpLakkdXUwnYPEDSFZBFwUms5nva5KH8eQV9b64?cluster=devnet).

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
bun run dev            # open http://localhost:5173/?pay=1
bun run check          # format, lint, typecheck and unit tests
```

To buy one ticket on Devnet from the command line, run `PAY_KEYPAIR=<test-only key JSON with Devnet SOL> bunx playwright test pay.devnet --project=desktop-chromium`. It opens the token payment sheet on Market with a test wallet, pays and checks the NFT. Each run uses one coin from the paid inventory.

`bun run dev` serves `/api/pay/*` from the same handler as production (`worker/index.ts`), inside the local Workers runtime. Copy `.env.example` to `.env` for local values.

- **No CoinGecko key:** the page shows what is missing instead of failing.
- **`COINGECKO_PLAN=mock`:** the server uses fixed fake prices, and the page shows a "モック価格" banner.
- **Production:** run `wrangler secret put COINGECKO_API_KEY` and `wrangler secret put QUOTE_SIGNING_KEY` (its public key must be the signer registered in the Devnet config, `7BCqzFYDePXEDMu5rRcAmeqzeLjyzzxvZCfJj96aLe1j`). `PAID_PROGRAM_ID` and `QUOTE_RECIPIENT` are under `vars` in `wrangler.jsonc`, so a deploy from a branch without them breaks the token ticket.

The screenshots above were taken on the earlier `/pay` page; the same quote, verdict and pools now show in the payment sheet.

`src/contracts/coin-nft.ts`, `src/contracts/idl/coin_draw.json` and `src/contracts/nft-devnet.json` are the client, IDL and Devnet deployment record of the program behind the paid ticket, copied from [luster-finance/contracts](https://github.com/luster-finance/contracts) `client/`. `src/contracts/gacha.ts` and `src/contracts/clusters.json` come from the same place (the V1 program; its page is gone, its client and tests remain).

## Commands

Use Node 24+ and Bun 1.4.4. Install dependencies with `bun install --frozen-lockfile`. The prepare script installs Lefthook. See [the repository layout](docs/STRUCTURE.md) and [runtime configuration](docs/TECHNOLOGY.md).

```sh
bun install
bun run dev            # http://localhost:5173
bun run check          # format, lint, typecheck and unit tests
bun run deploy:dry     # build vinext and package the Worker locally
bun run start          # preview the built Worker (default http://localhost:4173)
bunx playwright install chromium
bun run test:e2e       # build and start a local Worker for headless checks
BASE_URL=http://localhost:4173 bun run test:e2e  # use an already built preview
bun run deploy         # Cloudflare Worker luster-testnet -> testnet.luster.finance
```

Without `BASE_URL`, the route suite starts its own preview on port 5179 and reports an error if that port is occupied. To use an existing preview, build the current checkout first and specify the URL explicitly. The route suite needs no wallet and sends nothing. The two suites that send real Devnet transactions (`v3-draw.devnet`, `pay.devnet`) run only with a dedicated test key and only when asked; each uses one coin of shared stock.
