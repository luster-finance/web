# LUS-121 WebKit 回帰と撮影コスト

基準は 2edddecf2736bfa39625f81333da7a5737f849f1。GitHub Actions 50004082460 の失敗は WebKit 6件。必須 CI は [check](https://github.com/luster-finance/web/actions/runs/50004082460)。

## Linux WebKit の製品ビルド再現

同一の 2edddec の bun run deploy:dry 配布物でテスト。iPhone 14 エミュレーション・Desktop Safari、Playwright 1.65.2 noble ARM64。詳細→Gacha／Profile で route-enter-a の animationend の後、menu-enter と VT が完了し、再度 route-enter-a の animationstart が発生。証跡は rc3-reproduction-same-build 内の browser-events.json と trace.zip。

Profile は署名なし・署名あり・セッション復元の3状態で、正しいプレス後の3／14／34フレームを取得した。署名なしでは計測開始から旧撮影終了だけで約1.3秒。元の観測器は2500msで停止するが、復元後のrAFはその後も継続した。CIの同じ3件は1フレーム。再訪のタイムアウトはこのローカル再現で発生しなかった。

## 画面外カード

現行固定プレビュー、Chromium 159、390×844、RTT400＋CPU4倍。計測時は録画・詳細検査なし。3回暖機後に12操作。単独の要因比較につきPMの判定用30操作とは別。grid-lean.json に生サンプル。

|試作|件数|p50 (ms)|p95 (ms)|
|---|---:|---:|---:|
|normal|12|73.6|110.2|
|mobile-cards|12|43.4|57.6|
|mobile-cards-viewport|12|49.3|89.2|

別試行CDPトレース。撮影に要した時間にはブラウザのスケジューリングと合成を含む。各列はタップ→update、update同期処理、update返却→ready、タップ→最初の擬似要素を検出したrAF。

|設定|到着先|旧撮影 (ms)|同期更新 (ms)|新撮影 (ms)|擬似要素初回 (ms)|
|---|---|---:|---:|---:|---:|
|normal|market|36.0|20.9|33.7|101.4|
|normal|profile|29.7|11.1|5.4|59.5|
|normal|gacha|16.0|21.4|45.6|103.9|
|mobile-cards|market|33.7|29.8|13.4|97.0|
|mobile-cards|profile|17.9|7.2|4.4|41.3|
|mobile-cards|gacha|12.5|16.1|10.6|57.3|
|mobile-cards-viewport|market|21.9|20.5|8.2|66.5|
|mobile-cards-viewport|profile|23.6|12.3|10.6|61.2|
|mobile-cards-viewport|gacha|16.3|18.8|12.2|64.5|

深いスクロールの比較は rc4-grid-geometry.json。標準／初期の CSS 試作で Gacha は全チェックポイントで先頭カードの位置と番号が一致。Market は番号が一致し、初期の高さ推定を284pxに丸めると深い位置で約1pxずれた。製品候補の寸法は実測283.796875pxに合わせて再検証する。

旧版の入力確認時に古いViteのHTMLが新しいチャンクと食い違ったランは除外した。上記の再現は再ビルドし、同一サーバーの配布物を確認した結果。
