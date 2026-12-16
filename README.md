# LUS-116 ヘッダーと下タブの証跡

- アプリ SHA: `c8d926c1f18bc5b9250636450471bf0f095e3034`（比較元 `b7e4a35`）
- ログイン中と読み込み中は design-review の模擬認証です。実ログインではありません。署名・送金はできません。
- レビュー用の固定版（ASSETS のみ）: https://2d57621e-luster-lus113-review.yamadaasuma.workers.dev/design-review
- `matrix-before.json` はローカルの基準版、`matrix-after.json` は上の固定版を `header-matrix.ts` で測った結果です。Chromium / WebKit × 1440・390・360 × 4言語 × 認証3状態の72件です。
- 比較画像は同じ条件（日本語、PC は Chromium、SP は WebKit で 900px スクロール）で撮っています。
