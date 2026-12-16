# LUS-116 ヘッダーと下タブの証跡

- アプリ SHA: `02832b2947b4d9694136ccc24d6f5605e3a70776`（比較元 `b7e4a35`）
- ログイン中、アドレス未取得、読み込み中は design-review の模擬認証です。実ログインではありません。署名・送金はできません。
- レビュー用の固定版（ASSETS のみ）: https://866f8f31-luster-lus113-review.yamadaasuma.workers.dev/design-review

## 計測

`header-matrix.ts` で、1440・390・360 × 4言語 × 4状態（読み込み中、未ログイン、ログイン中、アドレス未取得）を測りました。

| | Chromium（48件） | WebKit（48件） |
| --- | --- | --- |
| CLS | 実測 0 | 未計測（`layout-shift` に非対応。JSON は `null`） |
| 状態ごとの矩形の差 | 0 | 0 |
| 横はみ出し | 0 | 0 |
| ボタンの内容が余白の内側に収まる | 36件すべて | 36件すべて |

読み込み中の枠には内容がないため、「収まる」の判定対象から外れます（JSON の `inset` は `null`）。

- `matrix-after.json`: 上の固定版
- `matrix-c8d926c.json`: 初回レビューの版。PC の日本語「ログイン済み」が Chromium で左右2pxずつはみ出しています。
- `matrix-before.json`: 基準版。アドレス未取得の状態はレビュー用に後から足したため、含みません。

## PC の日本語「ログイン済み」の左右の余白

必要な余白は、線と padding を合わせて 11px です。

| | 修正前 `c8d926c` | 修正後 `02832b2` |
| --- | --- | --- |
| Chromium | 9px / 9px | 13px / 13px |
| WebKit | 11.98px / 11.98px | 15.98px / 15.98px |
