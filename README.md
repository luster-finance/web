# PR #35 のヘッダー比較

左が配信前の本番（536fb31、0c46cbf2）、右が候補（5642eb51、5aaf4d8c）。同じ Chromium とビューポートで撮影した。

| 360px 英語 | 360px 日本語 |
| --- | --- |
| ![英語](candidate-360-en.png) | ![日本語](candidate-360-ja.png) |

[390px 英語](candidate-390-en.png)・[390px 日本語](candidate-390-ja.png)・[1440px](candidate-1440-en.png)・[320px 日本語](candidate-320-ja.png)

[本番の実測](before.json)・[候補の実測](candidate.json)。数値は文字からリンク両端までの CSS px。360・390px は4言語とも1行で、隣り合う操作要素の重なりは0件。英中韓は18〜22px、日本語は360pxで5.2〜5.5px、390pxで12.8〜12.9px。1440px のリンクはともに96×35px。320px 日本語では右端のはみ出しが18.7pxから2.7pxになった。

固定先は https://testnet.luster.finance/ 。各リクエストに以下を付ける。通常アクセスは切替まで元の版を返す。候補の CSS は `/_next/static/css/DOPt4qd6.css`。

```http
Cloudflare-Workers-Version-Overrides: luster-testnet="5aaf4d8c-d364-4b3a-b992-d258453d5037"
```

ローカルと固定候補でそれぞれ Linux Chromium・WebKit のヘッダー42件が合格。Market・Profile往復、設定の言語切替、trade-demo、pay、coins/07、portfolioを390・1440pxで確認した。console error・page error・HTTP 4xx/5xx は0件だった。

### refresh の追加確認

上の「エラー0件」は最初の画面操作の観測値。別の Chromium 検証では、候補固定の /pay と /coins/07 で /api/v3/refresh が502を返した。旧版100%の通常配信でも、同じ Playwright のリクエストルーティングを有効にすると両経路で502が再現した（レビュアーの観測）。

3:55 UTC に新しい Chromium コンテキストで、旧版固定・候補固定・通常配信の3条件からそれぞれ2経路を直接開いた。6回ともダイアログが開き、観測中の自動 refresh は0回だった。[操作記録](direct-refresh.json)

同じ時間帯に3条件で取得した index の最終成功は02:29:37 UTCで、候補を登録する約82分前。3条件とも同じ index slot と同じ lastError を返した。エラーには上流RPCの429と403が含まれ、エラー文のSHA-256先頭12桁は3条件とも 9e9a39ebd28f。Worker は indexRun が例外を送出すると refresh に502を返す。共有リースで更新中は再確認を待つため、毎回refreshが発生するわけではない。今回のCSS変更でこのコードやbindingに差分はない。[値を伏せた照合記録](index-health.jsonl)
