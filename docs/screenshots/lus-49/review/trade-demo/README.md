# Browser trade rehearsal for Rialva Mandorla Ducat #79

[Open the Japanese demo](https://pr11-trade-demo-luster-testnet-pr11.yamadaasuma.workers.dev/trade-demo?lang=ja) · [integrated build 5217268](https://0da85a90-luster-testnet-pr11.yamadaasuma.workers.dev/trade-demo?lang=en).

Mira owns Rialva Mandorla Ducat #79 at the start. Choose **List for sale**, enter **0.375 demo SOL**, and confirm. Choose **Switch to buyer** to act as Noor, then **Buy now** and **Confirm purchase**. The last sale changes from 0.25 to 0.375, the owner changes to Noor, and the new point and row use that same price. Reloading retains the sale. **Reset demo** restores Mira and the two original sample sales. New visitors start with their own book.

The coin name and art come from the checked-in coin catalogue. The opening 0.20 and 0.25 prices are authored fixtures. The later sale is an interaction in this tab. Amounts use the marketplace's SOL parser and exact integer lamports. The demo uses sessionStorage, signs nothing and sends no API, RPC or wallet requests. The normal Market and Profile continue to use their configured network data. The dedicated preview has its own D1 database, no quote credentials, and network trading disabled.

The shared select and price input are 48 px high at 360, 390 and 1440 px. The select has the shared chevron. [Previous controls](fields-before.webp) · [Current controls](fields-after.webp).

## Browser results

Headless Chromium exercised listing and purchase in English, Japanese, Simplified Chinese and Korean at 1440, 390 and 360 CSS pixels. Each run verified the collector switch, invalid price rejection, exact amount, point coordinates and labels, ownership, three ordered receipts, reload, an independent visitor and reset. The page remained within each viewport, the note and confirmation were visible together, each request stayed on the preview origin, and there were zero console or uncaught errors during the demo. The same test failed on the previous preview because the trade page was missing.

At 1440 and 390 pixels the normal Market showed ten designs. We opened #79, changed 7D/30D/All, opened Proof, Activity and Details, and selected the token ticket and BONK. The normal Profile showed the guest Coins and Pulls panels. Application API requests used the preview origin, with zero uncaught errors. The SOL and BONK quote requests returned HTTP 503 on this keyless preview at both widths. The existing deterministic Worker tests covered signed quote display, changing the language/currency and reopening the ticket.

| Width | Before listing                 | Purchase confirmation            | After purchase                 |
| ----- | ------------------------------ | -------------------------------- | ------------------------------ |
| 1440  | [Mira, 0.25](before-1440.webp) | [Mira → Noor](confirm-1440.webp) | [Noor, 0.375](after-1440.webp) |
| 390   | [Mira, 0.25](before-390.webp)  | [Mira → Noor](confirm-390.webp)  | [Noor, 0.375](after-390.webp)  |
| 360   | [Mira, 0.25](before-360.webp)  | [Mira → Noor](confirm-360.webp)  | [Noor, 0.375](after-360.webp)  |

The integrated source is [web #21 at 5217268](https://github.com/luster-finance/web/commit/521726860569a07a754e42676b54166c000a0fc0). Its production build, Wrangler dry-run and [CI with 126 unit and 36 built-Worker browser tests](https://github.com/luster-finance/web/actions/runs/48568806407) passed. [Web #11 CI at c85c108](https://github.com/luster-finance/web/actions/runs/48568076641) passed 136 unit tests and 36 built-Worker browser tests before the inventory migration. The 12 hosted demo combinations run as three Playwright tests. On public Market and Profile the browser sent no refresh POST. The dedicated D1 inventory had no indexed coins. For #79 the product sheet showed an unavailable holder and a demo reference-price chart. Signed localnet results appear below. To rerun against the pinned deployment:

```sh
BASE_URL=https://0da85a90-luster-testnet-pr11.yamadaasuma.workers.dev \
DEMO_PREVIEW_URL=https://0da85a90-luster-testnet-pr11.yamadaasuma.workers.dev \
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

## 共通IDLでのlocalnet検証

web `10071c3` と contracts `ac43851` で、抽選・売買・決済の3つのIDLをビルド成果物と照合しました。Agave 4.4.2の隔離環境で、売買のPlaywrightテスト23件が通りました。有料抽選では、署名した見積額、領収額、支払先の残高増加がいずれも20,833,334 lamportsでした。別のORAO手数料口座の残高増加は300,000 lamportsでした。

統合版 `5217268` で同じlocalnetの #89 を開き、0.5 SOLの約定がチャート・購入者・4言語の履歴で一致することも確認しました。[日本語の約定履歴](localnet-history-ja.webp)

同じ環境でブラウザからもう1回引くと、在庫は95枚から94枚に、取得済みは5枚から6枚に変わりました。抽選前の #61 はプールにあり、確定後の所有者は抽選したウォレットと一致しました。手順は、隔離したvalidatorとindexerを起動し、`INVENTORY_KEYPAIR` に一時ウォレットを指定して、ローカルWorkerに対して `bunx playwright test inventory-draw.devnet --project=desktop-chromium` を実行します。この検証ではローカルで乱数要求に応答しました。

| localnetで抽選前                              | #61の抽選結果                                     |
| --------------------------------------------- | ------------------------------------------------- |
| [![抽選前](draw-ready.webp)](draw-ready.webp) | [![抽選結果](draw-result.webp)](draw-result.webp) |

在庫の枚数が未取得の場合も、日本語Marketと商品詳細を開いた状態のページ幅が360pxに収まります。修正前は369pxでした。[Marketの比較](stock-market-360.webp) · [商品詳細の比較](stock-sheet-360.webp)
