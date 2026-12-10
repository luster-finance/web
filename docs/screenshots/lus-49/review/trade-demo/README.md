# Browser trade rehearsal for Demo Collection #79

[Open the Japanese demo](https://pr11-trade-demo-luster-testnet-pr11.yamadaasuma.workers.dev/trade-demo?lang=ja) · [immutable build 91ed5ad](https://e9397829-luster-testnet-pr11.yamadaasuma.workers.dev/trade-demo?lang=en).

Mira owns Rialva Mandorla Ducat #79 at the start. Choose **List for sale**, enter **0.375 demo SOL**, and confirm. Choose **Switch to buyer** to act as Noor, then **Buy now** and **Confirm purchase**. The last sale changes from 0.25 to 0.375, the owner changes to Noor, and the new point and row use that same price. Reloading retains the sale. **Reset demo** restores Mira and the two original sample sales. New visitors start with their own book.

The coin name and art come from the checked-in Demo Collection catalogue. The opening 0.20 and 0.25 prices are authored fixtures. The later sale is an interaction in this tab. Amounts use the marketplace's SOL parser and exact integer lamports. The demo uses sessionStorage, signs nothing and makes no browser API, RPC or wallet requests. The normal Market and Profile continue to use their configured network data. The dedicated preview has its own D1 database, no quote credentials, and network trading disabled.

## Browser results

Headless Chromium exercised listing and purchase in English, Japanese, Simplified Chinese and Korean at 1440, 390 and 360 CSS pixels. Each run verified the collector switch, invalid price rejection, exact amount, point coordinates and labels, ownership, three ordered receipts, reload, an independent visitor and reset. The page remained within each viewport, the note and confirmation were visible together, each request stayed on the preview origin, and there were zero console or uncaught errors during the demo. The same test failed on the previous preview because the trade page was missing.

At 1440 and 390 pixels the normal Market showed ten designs. We opened #79, changed 7D/30D/All, opened Proof, Activity and Details, and selected the token ticket and BONK. The normal Profile showed the guest Coins and Pulls panels. Application API requests used the preview origin, with zero uncaught errors. The SOL and BONK quote requests returned HTTP 503 on this keyless preview at both widths. The existing deterministic Worker tests covered signed quote display, changing the language/currency and reopening the ticket.

| Width | Before listing                 | Purchase confirmation            | After purchase                 |
| ----- | ------------------------------ | -------------------------------- | ------------------------------ |
| 1440  | [Mira, 0.25](before-1440.webp) | [Mira → Noor](confirm-1440.webp) | [Noor, 0.375](after-1440.webp) |
| 390   | [Mira, 0.25](before-390.webp)  | [Mira → Noor](confirm-390.webp)  | [Noor, 0.375](after-390.webp)  |
| 360   | [Mira, 0.25](before-360.webp)  | [Mira → Noor](confirm-360.webp)  | [Noor, 0.375](after-360.webp)  |

The production build and Wrangler dry-run passed. The integration with main passed 128 unit tests, 23 route/preference tests and all 23 isolated localnet marketplace E2Es using Agave 4.4.2, real local programs, and disposable wallets. The preview's 12 locale/width combinations are executed as three Playwright tests. To rerun against the pinned deployment:

```sh
BASE_URL=https://e9397829-luster-testnet-pr11.yamadaasuma.workers.dev \
DEMO_PREVIEW_URL=https://e9397829-luster-testnet-pr11.yamadaasuma.workers.dev \
bunx playwright test trade-demo --project=desktop-chromium
```

## 商品詳細の期間ボタンと日本語

同じ #79 を開き、7日・30日・全期間を順に選びました。修正前はすべて幅44pxで、文字から枠の外側までの余白は順に12.3、8.6、4pxでした。修正後は幅45.4、52.7、62px、左右の余白はすべて13px（枠1pxを含む）です。360、390、1440pxの全9通りでラベルは1行、期間ボタンとダイアログの横はみ出しは0pxでした。番号は10個表示され、360pxと390pxでは商品詳細の左右に16pxの余白があります。オファー日数のチップには既に左右12pxの余白があります。

| 画面幅 | 同じ商品・同じ期間。左が修正前、右が修正後 |
| ------ | ------------------------------------------ |
| 360px  | [商品詳細を比較](periods-360.webp)         |
| 390px  | [商品詳細を比較](periods-390.webp)         |
| 1440px | [商品詳細を比較](periods-1440.webp)        |

| 画面         | 修正前                                 | 修正後                                     |
| ------------ | -------------------------------------- | ------------------------------------------ |
| マーケット   | 景品の評価額はデモ用です               | 表示額はデモ用の参考価格です               |
| 商品詳細     | 証明                                   | 発行・保有情報                             |
| プロフィール | ログインすると保有コインを確認できます | ログインすると、自分のコインが表示されます |
| 決済         | トークンで ￥500 支払う                | ￥500をトークンで支払う                    |
| 売買デモ     | 操作する参加者                         | 誰として売買しますか？                     |
