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

Pay は左が `5eea124`、右が再修正後。上から 1440、1280、1024、768×900 と 390×844 で、同じ模擬支払いの失敗を撮影した。1440px ではモーダルから 16px、画面右端から 74px の位置に通知を表示する。それより狭い撮影幅では通知が待機し、主操作の上に失敗文と Retry が残る。

| Chromium                          | WebKit                          |
| --------------------------------- | ------------------------------- |
| [比較](chromium-pay-overlap.webp) | [比較](webkit-pay-overlap.webp) |

## 見積もり失敗と下部シートの境界

左は `85edbce`、右は修正後。上から 1440×900 の見積もり通知、1024×900 の欄内 Retry、700×1180 と 700×740 の支払いシート。同じ実寸で、上に空きがある場合の通知と、待機する場合の表示を比較した。

| Chromium                               | WebKit                               |
| -------------------------------------- | ------------------------------------ |
| [比較](chromium-quote-breakpoint.webp) | [比較](webkit-quote-breakpoint.webp) |
