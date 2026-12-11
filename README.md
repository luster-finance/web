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
