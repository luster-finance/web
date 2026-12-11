# LUS-81 在庫インデックスの確認

[PR #40](https://github.com/luster-finance/web/pull/40) の head は `d1eedf4352d90ce5c966223a2bb567323cba91a7`。2026年12月11日 UTC に確認した。

## 通常プレビュー

[最終 head の固定版](https://a951d277-luster-lus69-preview.yamadaasuma.workers.dev/) と [1ac4e00 の固定版](https://0b0b06b6-luster-lus69-preview.yamadaasuma.workers.dev/) は同じアプリ成果物を使う。最終コミットは回帰テストの追加。専用 D1 の ID は `4b126d44-b1b2-4286-87f5-d2681b5293e3`。secret は 0 件。初版への refresh は公開 RPC の 429/403 で失敗し、専用 D1 は在庫97を表示した。[binding](preview/preview-bindings.json)・[refresh 応答](preview/preview-refresh-1ac4e00.json)

最終固定 URL 上でトップ → Market → #62 → Profile → Pulls を Chromium で操作した。スマホ幅ではメニューから遷移。本文とページのオリジンを各遷移後に確認した。両画面サイズとも console warning/error、pageerror、同一オリジンの HTTP 4xx/5xx は各0件。Profile は未ログインで Pulls のサインイン案内が出た。[操作ログ](preview/routes.json)

| 画面 | PC 1440×900 | スマホ 390×844 |
| --- | --- | --- |
| トップ | [画像](preview/desktop-top.webp) | [画像](preview/mobile-top.webp) |
| Market | [画像](preview/desktop-market.webp) | [画像](preview/mobile-market.webp) |
| #62 | [画像](preview/desktop-coin.webp) | [画像](preview/mobile-coin.webp) |
| Profile | [画像](preview/desktop-profile.webp) | [画像](preview/mobile-profile.webp) |

## 認証付き workerd と実 Devnet

同じビルドと互換設定を Wrangler CLI のローカル workerd で起動し、既存 QuickNode とローカル D1 で実際の indexRun を実行した。08:17:24.095 UTC のインデックスは slot 531840276。0件まで履歴を処理した時点で、別の公式 Devnet RPC から slot 531840285 のプールと全100口座を読み、各アドレス・所有者・エスクロー状態、在庫96、直近4件の settle 取引と固有の受領アドレス、順番と個体番号が一致した。#39 の受領は `6AB5QpVK87LrdET2Z85bWifdCKo5qfd64VeKYEATT6Hw`、決済 slot 531837672。[照合結果](authenticated/authenticated-compared.json)・[各更新の時刻と slot](authenticated/local-index-runs.json)

本番旧版の観測時は slot 531753303、在庫97。既存の Worker が後続の #39 を取り込んだことを示す証跡は Home の本番反映時に確認する。ローカルの実チェーン更新は手動 refresh で実行した。PC・スマホとも新取得後の残数は96、受領は #39、#62、#15、#10。[旧版本番の記録](baseline/production-before.json)・[ローカル画面の記録](authenticated/authenticated-ui.json)

| 画面 | 更新前の本番 | 認証付きローカル workerd |
| --- | --- | --- |
| PC トップ | [画像](baseline/before-desktop-m.webp) | [画像](authenticated/authenticated-desktop-m.webp) |
| スマホトップ | [画像](baseline/before-mobile-m.webp) | [画像](authenticated/authenticated-mobile-m.webp) |
| PC Market | [画像](baseline/before-desktop-market.webp) | [画像](authenticated/authenticated-desktop-market.webp) |
| スマホ Market | [画像](baseline/before-mobile-market.webp) | [画像](authenticated/authenticated-mobile-market.webp) |

## 回帰試験

Wrangler のテストハーネスでローカル D1 と障害を返す RPC を使い、Worker の scheduled イベントを直接呼んだ。以前の例外処理を戻すと outcome が `ok` になり試験は失敗した。修正後は `exception` となり、D1 の取得時刻とスロットは未取得のまま。認証付き fetch と在庫未取得状態の画面を含む3件が成功した。既存スナップショットを保持する単体テストも実行した。[最終 head の CI](https://github.com/luster-finance/web/actions/runs/48742767414/job/149838812477)

