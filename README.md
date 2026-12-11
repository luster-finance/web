# LUS-82 と verify-luster-web の確認記録

対象の head は `a052235452d9c46dedbbb2324978c81f3176bb81`（基点 `39d46cc`、release/testnet-v3-8857e596）。確認は 2026-12-11 UTC に行った。

## LUS-82 の再現結果

基点では再現しなかった。未サインインでは Solana ライブラリを読み込まないため `started` が false のままになり、在庫の読込（`loadIndex`）からボタンが再描画されない。そのため押下中に在庫の応答が届いても `Draw now` は差し替わらない。押下中の差し替えは Chromium・WebKit とも0回で、Privy が開いた。有料チケットの入口は PR #41 で削除済み。

この PR では製品コードを変えない。受け入れ条件の「Chromium・WebKit で固定する」を満たすため、`DESIGN_REVIEW_URL` なしでも動く経路試験を追加した。試験の検出力は変異で確認した。`loadIndex` が常に `render()` を呼ぶよう一時的に書き換えると、両エンジンで Privy が開かずに失敗した。この変異はコミットしていない。

| | Chromium 1440 | WebKit 390 |
| --- | --- | --- |
| head（成功） | ![](local/pass-desktop-chromium.jpg) | ![](local/pass-mobile-webkit.jpg) |
| 変異（失敗） | ![](local/mutation-desktop-chromium.jpg) | ![](local/mutation-mobile-webkit.jpg) |

ログは [local-final-head.log](logs/local-final-head.log)、[成功時の report](logs/local-pass-report.json)、[変異時の report](logs/local-mutation-report.json)。

## 固定プレビュー

https://98096ab5-luster-lus69-preview.yamadaasuma.workers.dev （Worker version `98096ab5-3cca-42fe-a502-dfa44499397d`、tag は上記 head、専用 D1、ルート・cron・secret なし）

`verify.ts drive --base` で4つの経路試験を両エンジンで実行し、すべて成功した。`look` で5画面を PC 1440（Chromium）とスマホ 390（WebKit）で開いた。10件とも最終 URL はプレビューのオリジンのままで、console の warning/error、pageerror、同一オリジンの 4xx/5xx はいずれも0件だった。[preview.log](logs/preview.log)

| 画面 | PC 1440 | スマホ 390 |
| --- | --- | --- |
| トップ | ![](preview/top-lang-en-1440.jpg) | ![](preview/top-lang-en-390.jpg) |
| Market | ![](preview/market-lang-en-1440.jpg) | ![](preview/market-lang-en-390.jpg) |
| コイン #62 | ![](preview/top-coin-62-lang-en-1440.jpg) | ![](preview/top-coin-62-lang-en-390.jpg) |
| Profile | ![](preview/profile-lang-en-1440.jpg) | ![](preview/profile-lang-en-390.jpg) |
| 売買デモ | ![](preview/trade-demo-lang-en-1440.jpg) | ![](preview/trade-demo-lang-en-390.jpg) |
| 押下中の在庫応答後 | ![](preview/draw-first-press-desktop-chromium.jpg) | ![](preview/draw-first-press-mobile-webkit.jpg) |
