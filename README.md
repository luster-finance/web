# LUS-90 WebKit のページ遷移

固定プレビュー [c6eea274ff05f8712585271395411081c88384f3](https://604a9d0d-luster-lus69-preview.yamadaasuma.workers.dev)。比較元は release/testnet-v3-8857e596 の 9418232。

| 条件 | PC 1440×900 | スマホ 390×844 |
| --- | --- | --- |
| Profile から離脱。左が旧版、右が修正版 | [前後の画像](1440-departure.webp) | [前後の画像](390-departure.webp) |
| 修正版。左が履歴から戻った Profile、右がモジュールに HTTP 503 を返した Profile | [画面画像](1440-return.webp) | [画面画像](390-return.webp) |

離脱時の案内は通常撮影の前に文書ごと消える。前後の画像は WebKit で遷移先の応答を保留し、モジュール取得中断後の Profile の DOM を、スクリプトと iframe を除いて同じオリジン・ビューポートで再表示して撮影した。復帰時と 503 の画像は固定プレビューの実画面をそのまま撮影した。

- [固定プレビューで直接撮影した主要5画面（PC・スマホ）](screens/)
- [修正前に履歴の障害表示が出ない記録](lus90-mkt-red.log)
- [旧版での失敗](lus90-old2.log)
- [固定プレビューのモバイル WebKit 回帰試験](lus90-preview-webkit.log)
- [固定プレビューのデスクトップ Chromium 試験](lus90-preview-chromium.log)
- [主要画面をたどった両ブラウザの記録](lus90-preview-paths.log)
- [元の撮影手順によるネットワークと画面の記録](navigation.json)。固定プレビューの履歴には精算済みの抽選が0件のため、トップでは履歴カードまたは空の状態の表示を待った。単品と Profile の撮影順・フォント待ち・遷移は元のまま。
