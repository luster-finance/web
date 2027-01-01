# 入金案内と抽選の初回操作 (#416)

[#462](https://github.com/luster-finance/web/issues/462)適用後は、次の手順の購入入口にGacha、Market、Profileを使います。下記は#416修正時の記録です。

Chromiumで同じ固定データと模擬ウォレットを使い、修正の前後を撮影しました。抽選の見本は1 SOLの残高から始まり、見積もりと模擬署名依頼の回数を検査します。署名依頼の見本は拒否で終わり、取引は送信されません。

| 画面と操作                                     | 修正前                                                   | 修正後                                                      |
| ---------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------- |
| Gacha 1440px、残高を待つ間に入金案内を閉じる   | ![使用できる表示のままのDraw now](before-draw-1440.webp) | ![同じボタン位置で無効のChecking…](after-draw-1440.webp)    |
| Gacha 390px、同じ操作                          | ![使用できる表示のままのDraw now](before-draw-390.webp)  | ![同じボタン位置で無効のChecking…](after-draw-390.webp)     |
| Market 1440px、入金案内を開いたままGachaに到着 | ![Gacha到着時に案内が閉じる](before-arrival-1440.webp)   | ![Gacha到着後も開いている入金案内](after-arrival-1440.webp) |
| Market 390px、同じ操作                         | ![Gacha到着時に案内が閉じる](before-arrival-390.webp)    | ![Gacha到着後も開いている入金案内](after-arrival-390.webp)  |

404経由で1回押してGachaの模擬確認が開いた状態は、隔離プレビューの見本で撮影しました。[1440px](preview-404-1440.webp) [390px](preview-404-390.webp)

Gachaで案内を閉じた直後に計測したボタンは、両版で1440px時が338×56px、390px時が328×56pxでした。390pxの画像ではスクロール量に75pxの差があり、スクロールを加えた文書内のボタンのY座標は両版468.56pxでした。案内を開いている間の幅は、両版でそれぞれ600pxと390pxです。

## 再現手順

1. Gacha、Market、コイン詳細(`/coins/10`)、Profileのどれかで「今すぐ引く」を押します。試験が最初の残高応答を保留したら、アカウントメニューの「SOLを入れる」を開いて閉じます。「確認中…」の間は操作できず、応答を返した後の「今すぐ引く」で見本が1回だけ始まります。
2. Market、コイン詳細、Profileで「今すぐ引く」を押し、Gachaの応答を保留します。入金案内で宛先を展開し、Gachaの応答を返します。同じウォレットなら開いた案内とフォーカスを保持します。切り替えた場合や確認中なら宛先が消え、再確認から表示できます。
3. `/no-such-page`のナビゲーションでMarketを押し、Marketの応答を保留します。読み込み画面で「今すぐ引く」を1回押すと、Gachaで見本が1回だけ始まります。

次のコマンドで固定応答と模擬ウォレットを利用した試験を実行できます。専用の空きポートを指定してください。

```sh
bun run build --config e2e/fixtures/draw-account/vite.config.ts
node e2e/serve.ts --port 5216
```

```sh
DRAW_ACCOUNT_E2E=1 BASE_URL=http://127.0.0.1:5216 bunx playwright test draw-account.spec.ts \
  --project=desktop-chromium --project=mobile-webkit -g 'deposit handoff'
```
