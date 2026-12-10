# LUS-60 display settings

Application `0bc5b5a` includes PR #11 at `d6384b7`. The Design Lead approved the four-language comparisons at `42b9fba` and the signed-out phone Profile at `0bc5b5a`. The two headers in each comparison show the same viewport and login state. The new control sits between the network and wallet on desktop. On the phone it shows the language code and opens a bottom sheet.

| Header            | Before and after                     |
| ----------------- | ------------------------------------ |
| Desktop · 1440 px | ![Desktop headers](header-1440.webp) |
| Phone · 390 px    | ![Phone headers](header-390.webp)    |

Each image below shows English, Japanese, Simplified Chinese and Korean in that order. Market and Profile read the real local validator and indexer. The buyer and seller are disposable local wallets. The example listing is 0.5 SOL in every language. The settings examples use the explicitly labelled CoinGecko mock plan, so the conversion can be reproduced offline.

| View               | Desktop · 1440 px                                                       | Phone · 390 px                                                      |
| ------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Market             | [![Desktop Market](market-1440.webp)](market-1440.webp)                 | [![Phone Market](market-390.webp)](market-390.webp)                 |
| Picker             | [![Desktop Picker](picker-1440.webp)](picker-1440.webp)                 | [![Phone Picker](picker-390.webp)](picker-390.webp)                 |
| Profile · Coins    | [![Desktop Profile · Coins](profile-1440.webp)](profile-1440.webp)      | [![Phone Profile · Coins](profile-390.webp)](profile-390.webp)      |
| Profile · Listings | [![Desktop Profile · Listings](listings-1440.webp)](listings-1440.webp) | [![Phone Profile · Listings](listings-390.webp)](listings-390.webp) |
| Coin detail        | [![Desktop Coin detail](coin-1440.webp)](coin-1440.webp)                | [![Phone Coin detail](coin-390.webp)](coin-390.webp)                |
| Buy now            | [![Desktop Buy now](buy-1440.webp)](buy-1440.webp)                      | [![Phone Buy now](buy-390.webp)](buy-390.webp)                      |

[Full-size captures](captures.zip) · [Focus ring and longest navigation at 360 px](focus-360.webp) · [Synthetic large CNY and KRW amounts on actual cards](edge-cases.webp)

[Japanese header in both login states at 360 and 390 px](japanese-headers.webp) · [Signed-in phone headers in four languages](wallets-390.webp) · [English USD and EUR on desktop](usd-eur-1440.webp) · [English USD and EUR on phone](usd-eur-390.webp)

The revised Japanese navigation uses 市場 and マイページ. Every measured gap is at least 8 px. All four phone wallets show both address ends (3tf…6De). The four translated listings have a single row of actions and the same 331.19 px height at 390 px. All listing images were decoded before capture and all four Profile tabs were visible. [Layout measurements](review.json)

## Browser checks

- Chromium received the expected language in the HTML before JavaScript for `ja`, `zh-CN`, `ko` and `de` (English fallback). Measured Market CLS was 0.0000 in all four cold loads at 390 px with 150 ms latency, 1.6 Mbps downstream and 4× CPU throttling.
- At 390 px and 1440 px, the header, wallet button, picker trigger, first prize card and draw button retained their geometry across all five currency choices and all four languages. At 360 px the header stayed on one line. Large amounts used compact notation and cleared the remaining count by more than 20 px.
- Keyboard opening focused the selected language. Arrow Down and Enter selected Simplified Chinese. Escape restored focus to the trigger. A new tab on the same browser profile reopened Profile in Chinese with the independent JPY override.
- Without rates, Market showed the original yen amount, and disabled other currencies in the picker. With the local mock rate, the same ¥500 ticket showed $3.33 in the English USD view. The five signed quote responses each decoded to **20,833,334 lamports** with a valid signature over 168 bytes. The UI showed 0.020834 SOL. No transaction was submitted to shared Devnet.
- Mobile Lighthouse, three cold navigations per route over a loopback HTTP/2 gzip proxy to the production Worker: Market and Profile each scored **100 / 100 / 100** for performance and SEO, with CLS 0 in every run. The same-machine PR #11 baseline scored 100 in all six performance and SEO runs. Baseline Lighthouse CLS was 0.00026 on Market and 0 on Profile. These measurements used flags off and no CoinGecko credential. Live provider latency was not measured.
- Local format, lint, typecheck and 122 unit tests passed. The Worker dry-run and 17 Chromium route/preference tests passed, including the legacy `/pay` redirect, token selection and close/reopen flow. The eight sitemap entries point at self-canonical documents with the advertised HTML language, including English in a Japanese browser.
- The original 390 px signed-out Profile on PR #11 (`d6384b7`) measured CLS 0.0165 under Wrangler, compared with 0.0000 after reserving the wallet rows. Both used the production bundle, mock pricing, a fresh Chromium context, 150 ms latency, 1.6 Mbps and 4× CPU. [Phone Profile comparison](guest-profile-390.webp)
- After closing the English USD ticket and choosing Japanese and EUR, both the heading and quote changed from $3.33 to €3.00. The selected token remained USDC and the quoted amount stayed 3.333334 USDC. This check used the live local quote endpoint with the mock CoinGecko plan. [Payment comparison before the stock-label correction](pay-revisit-390.webp) · [Updated Japanese / EUR sheet at 390 px](paid-stock-ja-390.webp) · [Recorded values](payment-revisit.json)
- The updated screenshot reads the paid inventory on Devnet (24 of 32 remaining at capture). The reopen E2E uses an inventory fixture with seven available and checks the full Japanese line, 有料抽選の残り 7 / 32 回.

[Browser measurements](checks.json) · [Before and after Lighthouse JSON reports](lighthouse.zip)
