# LUS-105 PR #51 の証跡（head `7dde508` → `00055ed`）

- 固定プレビュー: https://11b3589d-luster-web-pr-preview.yamadaasuma.workers.dev （`/__pr-preview` は SHA `7dde508c869b518f4f54eff6970d3a3a4cab9958`、version `11b3589d-684f-495f-b0ab-f70e832b2701`）
- PR エイリアス: https://pr-51-luster-web-pr-preview.yamadaasuma.workers.dev
- バインディングは `env.ASSETS` のみ（`wrangler deploy --dry-run` の出力）

## 中国語の期待値（EV）が折り返す問題

修正前は `CN¥95.00` が1行に収まらず、在庫が届くと2行に折り返していた。必要な幅は 20px の Geist Mono で 96px だが、列幅は 360px で 81px、390px で 91px、1440px で 95px しかない。修正後は `#m-ev:lang(zh) {font-size:min(20px,20cqi);line-height:23px;white-space:nowrap}` で、列幅に合わせて文字を縮める。

| 幅 | 修正前の EV 矩形（在庫到着後） | 修正後 | 修正後の文字サイズ | CLS 修正前 → 修正後 |
| --- | --- | --- | --- | --- |
| 1440 | y 601.2→578.2、高さ 23→46 | 変化なし（23） | 18.93px | 0.00006 → 0 |
| 390 | y 364.97→341.97、高さ 23→46 | 変化なし（23） | 18.27px | 0.00032 → 0 |
| 360 | y 364.97→341.97、高さ 23→46 | 変化なし（23） | 16.27px | 0.00031 → 0 |

英語は修正前後とも20px のまま変化なし。計測値は `ev-before.json` と `ev-after.json` にある。固定為替（JPY 1 = CNY 0.5）と在庫を返すモックで、ローカルの Worker ビルドを計測した。

![zh-CN の EV、修正前（左）と修正後（右）](zh-CN-ev-all.webp)

自動テストは `e2e/routes.spec.ts` の「Gacha stays in place」。フォント先と在庫先の両方を、英日韓は 390/1440px、中国語は 360/390/1440px で実行する。EV の矩形が変わらないことと、layout-shift が0件であることを確認する。修正前のビルドでは中国語の6件が失敗し、ほかの12件は通過した。修正後は18件すべて通過した。

## auth-header.spec.ts:101 のタイムアウト（en/ja）

原因は試験セットアップで、通知の競合ではなかった。#57 で release 側の `openPay()` に `|| import.meta.env.MODE === "design-review"` が入り、デザインレビューのビルドでは有料チケット（`live-paid.ts`）をマウントしなくなった。release のレビュー Worker には支払い用のモックがないため、release ではこれで問題なかった。一方このブランチのレビュー Worker は `/api/pay/config` と `/api/pay/quote` のモックを返す。そのため `?pay=1&review=quote-error` のシートに `.quote button` が出ず、`locator.click` が120秒でタイムアウトしていた。修正では、この条件を外して有料チケットをマウントする。

同じログにあった `opening.spec.ts:577` の「wallet switch」の失敗は、#57 のテストが古いヘッダーの「Your profile」リンクを探していたことが原因だった。このブランチではアカウントメニューのボタン（`Account menu, cGf…`）に置き換わっているため、テストをそちらに合わせた。

## ブラウザでの確認（Chromium、ヘッドレス）

`browser-preview.json` はプレビュー、`browser-testnet.json` は修正前の公開 testnet の結果。各画面の本文 h1、URL、HTTP ステータス、console の error と warning を記録した。プレビューでは5画面すべてが 200 で、console の error と warning は0件だった。ヘッダーのナビで Gacha→Market→Profile→Gacha と移動しても、同じ document のままヘッダーが保たれた（PC1440、SP390）。

プレビューは為替を返さないため、中国語の画面は `JP¥` で表示される。CNY の表示は上の固定為替の計測で確認した。

![SP390 zh-CN、公開 testnet（左）とプレビュー（右）](cmp-390-gacha-zh.webp)
![PC1440 zh-CN](cmp-1440-gacha-zh.webp)
![SP390 Profile](cmp-390-profile.webp)
![PC1440 Profile](cmp-1440-profile.webp)

## 回帰テスト

- レビュー用ビルド（`7dde508`）: auth-header（通知の英日、失敗と重複防止、ログインとログアウト）、opening（開封と Proof）、pack-submission。desktop-chromium・mobile-chromium・mobile-webkit で129件が通過し、11件はスキップ（ブラウザ条件）、失敗は0件。
- 通常ビルド（`7dde508` のアプリ）: test:e2e の各 spec（routes の #44 Pulls 行と Proof を含む）と wallet-shell。desktop-chromium で119件が通過した。pack-production の4件は #57 の旧ラベルが原因で失敗し、GitHub の check run 49510559485 でも同じ4件が失敗した。
- `00055ed`: pack-production の旧ラベル3箇所（`Sign in` を `SIGN IN` に、`Retry the same draw` を `Check payment status` に）を直した。新しいビルドで、3プロジェクトの10件すべてが通過した。固定プレビューは https://f157f4bc-luster-web-pr-preview.yamadaasuma.workers.dev （version `f157f4bc-cc70-4f7b-af2d-4fdc8d0a4628`）。
- `bun run check`、PR 本文の検査、`bun run deploy:dry`、pr-preview の dry run（ASSETS のみ）がすべて成功した。
