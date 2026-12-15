# PR #62 の SP390 フッターと固定プレビュー

[PR #62](https://github.com/luster-finance/web/pull/62) の head は [f205747](https://github.com/luster-finance/web/commit/f205747fc78f79f307e0f41357ca445bf31d13c1) です。SP390 の E2E は Web フォントを待った後、現在のページ末尾までスクロールし、描画フレームを待ってフッター全体と Draw バーの位置を測ります。許容値は 0.5px です。

Ubuntu 26.04.1 x86_64、Node 24.22.3、Bun 1.4.4、Playwright Chromium Headless Shell 159.0.8154.6（v1255）で、同じローカル公開 Worker・390×844・1 worker を使って比較しました。[環境](linux-engine.txt)

| 条件 | 結果 |
| --- | --- |
| 旧 E2E（3c9bcce） | 3回とも失敗。重なり 0.96875px。[ログ](old.log) |
| 修正後の E2E | 10回連続成功。[ログ](fixed.log) |
| Draw バーがフッターを隠すようにローカルで余白を取り除いた場合 | 1回実行し、重なり 71.96875px で失敗。[ログ](covered.log) · [画面](linux-covered-footer.webp) |
| `bun run check` | 単体117件成功。整形・lint・型検査も成功。[ログ](check-summary.txt) |

前回比較では `scrollY=13436`、実測した末尾が `13437` でした。今回の座標採取では、末尾の1px手前で `scrollY=13428`、フッター下端 `772.96875px`、バー上端 `772px` でした。End で `scrollY=13429` に到達するとフッター下端は `771.96875px` になりました。測定値はフッター下端からバー上端を引いた値です。[座標 JSON](geometry.json) · [旧 CI attempt 1](https://github.com/luster-finance/web/actions/runs/49480306484/attempts/1) · [旧 CI attempt 2](https://github.com/luster-finance/web/actions/runs/49480306484/attempts/2)

| 1px 手前 | End で末尾までスクロール |
| --- | --- |
| ![1px 手前](linux-one-pixel-short.webp) | ![末尾に到達](linux-keyboard-end.webp) |

## 固定プレビュー

[固定 URL](https://397bf0c9-luster-web-pr-preview.yamadaasuma.workers.dev) と [PR URL](https://pr-62-luster-web-pr-preview.yamadaasuma.workers.dev) が、同じ head と Cloudflare version `397bf0c9-8014-43b0-89c4-bb29f4b33e6d` を返しました。リソースのバインディングは ASSETS のみです。SHA と version は識別用メタデータです。POST `/api/v3/events` は405、GET `/api/v3/refresh` は404でした。[バインディング](preview.json) · [固定 URL の応答](fixed-metadata.json) · [PR URL の応答](alias-metadata.json) · [案内コメント](https://github.com/luster-finance/web/pull/62#issuecomment-7725215337)

macOS の Chromium 159.0.8154.6 で Gacha → Market → コイン #10 の Proof → Profile と Trade Demo を確認しました。コイン #58・#59 は詳細・API とも HTTP 200 で、プール内の表示を確認しました。PC1440/SP390 とも、最終実行の console・ページ・HTTP エラー、別オリジンへの通信は0件でした。先行2回の実行で一部のサムネイル要求がキャンセルされ、直接取得では対象3ファイルとも HTTP 200 でした。[最終ブラウザ記録](browser.json) · [先行実行](browser-initial-aborts.json) · [画像の再取得](thumbnail-rechecks.txt)

| 幅 | Gacha | Market | Proof | Profile | Trade Demo | コイン58 / 59 |
| --- | --- | --- | --- | --- | --- | --- |
| PC1440 | [画像](1440-gacha.webp) | [画像](1440-market.webp) | [画像](1440-proof.webp) | [画像](1440-profile.webp) | [画像](1440-trade-demo.webp) | [58](1440-coin-58.webp) / [59](1440-coin-59.webp) |
| SP390 | [画像](390-gacha.webp) | [画像](390-market.webp) | [画像](390-proof.webp) | [画像](390-profile.webp) | [画像](390-trade-demo.webp) | [58](390-coin-58.webp) / [59](390-coin-59.webp) |

[SP390 の固定版で End を押した画面](390-footer.webp)。旧・新固定版の Market 画像は両幅で SHA-256 が一致しました。[旧 PC1440](before-1440-market.webp) · [旧 SP390](before-390-market.webp)

## リリースブランチと GitHub チェック

最新の release `c2b5fd1`（PR #44）と新 head の merge-tree は競合なし。GitHub CI の検証用マージコミット `3e58f36` の親もこの2本です。PR ブランチへの更新はテスト修正1コミットです。[PR #44](https://github.com/luster-finance/web/pull/44) · [CI の検証用マージコミット](https://github.com/luster-finance/web/commit/3e58f36e172b98bff8b9a5632192526552465834)

<!-- checks -->

公開 Worker の `bun run test:e2e` は Chromium 90 件成功、5 件スキップ。[実行ログ](worker-e2e.log)

- check は実行中。[実行](https://github.com/luster-finance/web/actions/runs/49483949246/job/152334023920)
- build は成功。[実行](https://github.com/luster-finance/web/actions/runs/49483949329/job/152334024128)
- pullfrog は成功。[実行](https://github.com/luster-finance/web/actions/runs/49483950358)
- pullfrog-approval は成功。[実行](https://github.com/luster-finance/web/actions/runs/49483950358)
- 未解決レビューは0件。[スナップショット](review-threads.json)
