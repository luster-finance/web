# LUS-131 画面比較

左は release `62b403d`、右はこの変更。両側とも署名不能な design-review の同じ状態を撮影した。元画像の viewport は PC 1440×1000、SP 390×844。

| 対象                                                       | Chromium PC                        | Chromium SP                       | WebKit PC                        | WebKit SP                       |
| ---------------------------------------------------------- | ---------------------------------- | --------------------------------- | -------------------------------- | ------------------------------- |
| ヘッダー、アカウント、Add SOL                              | [比較](chromium-1440-account.webp) | [比較](chromium-390-account.webp) | [比較](webkit-1440-account.webp) | [比較](webkit-390-account.webp) |
| サインイン・支払い失敗の通知                               | [比較](chromium-1440-notices.webp) | [比較](chromium-390-notices.webp) | [比較](webkit-1440-notices.webp) | [比較](webkit-390-notices.webp) |
| 抽選結果、Profile 履歴、コイン詳細と Activity のスクロール | [比較](chromium-1440-sheets.webp)  | [比較](chromium-390-sheets.webp)  | [比較](webkit-1440-sheets.webp)  | [比較](webkit-390-sheets.webp)  |

## 初回レビュー後の通知

左は PR 初回 head `28f1dfb`、右はレビュー修正後。同じ2件の持続エラーでアカウントと言語メニューを開いた状態と、日本語切り替え後のエラー再表示を上から順に比較した。

| Chromium PC                              | Chromium SP                             | WebKit PC                              | WebKit SP                             |
| ---------------------------------------- | --------------------------------------- | -------------------------------------- | ------------------------------------- |
| [比較](chromium-1440-notice-review.webp) | [比較](chromium-390-notice-review.webp) | [比較](webkit-1440-notice-review.webp) | [比較](webkit-390-notice-review.webp) |

Pay の×付近は左が再提出時の `5eea124`、右が矩形の重なりを判定した後。上から 1280、1024、768px、いずれも高さ 900px。同じ模擬支払いのエラーを発生させた直後を撮影した。

| Chromium                          | WebKit                          |
| --------------------------------- | ------------------------------- |
| [比較](chromium-pay-overlap.webp) | [比較](webkit-pay-overlap.webp) |
