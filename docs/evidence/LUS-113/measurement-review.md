# LUS-113 フレーム計測プレビュー

封を右へ約1秒かけて引いて離す操作を3回繰り返します。最後まで引いたときも、指を離すと封が元に戻ります。3回目に中央値（p50）、p95、最大、推定欠落フレーム数が表示されます。機種名を入力でき、結果はコピーボタンから共有できます。 [日本語の固定計測URL](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja)

固定版の app SHA は `79ad7f8fc4deec921e86be070013cbcc6d78610d` です。Cloudflare の版は `63157378-7294-469d-80c5-9677a56f42c1` で、版タグは同じ SHA、binding は `ASSETS` のみです。レビュー用アダプターは署名を拒否し、ブラウザで観測した POST は同じ Worker の残高 fixture `getBalance` だけでした。Worker の配信一覧はバージョン追加前後で一致しました。 [レビュー入口](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [CI](https://github.com/luster-finance/web/pull/57/checks)

## 旧版と新版

左が旧固定版 `cff90db0`、右が新版です。旧版は幅390で封を95%引いて離すと通常開封に進み、5秒後も「結果を確認しています…」と `1 / 3 回` が残りました。回帰テストも `idle` を待って `wait` で失敗しました。旧版の計測用 fixture は結果の通知を60秒遅らせていました。 [旧固定URL](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja)

新版では通常のパックと同じ描画で封が指に追従します。通常開封へ進む二つの閾値（ドラッグ中と指を離した瞬間）を計測画面で止め、封を閉じる処理に進みます。キャンセルと横移動のない長押しは計測回数に含めません。通常の開封案内、開封ボタン、スキップは計測画面から取り除きました。Tab は表示中の項目を巡回し、Esc は画面を閉じてガチャ操作へフォーカスを戻します。

| 画面                         | 左が旧版、右が新版                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| PC 1440 × 900                | ![PC の初期画面。旧版と新版を横並び](measurement-pc.webp)                               |
| SP 390 × 844                 | ![SP の初期画面。旧版と新版を横並び](measurement-sp.webp)                               |
| SP で95%までドラッグしたあと | ![旧版は待機のまま1回、新版は封を閉じて3回の結果とコピーを表示](measurement-sp-95.webp) |

## タッチ操作

各行は390 × 844の独立したセッションです。毎回、タッチの `down → move → up` 後に封が閉じ、カウンタは `1 → 2 → 3`。各セッションで down 3件、move 72件、up 3件、cancel 0件を確認しました。待機、計測用の開封、結果カードの出現はなく、コンソールエラーと未捕捉のページ例外は各0件でした。

| ドライバ                                  | 45%を3回 | 70%を3回 | 95%を3回 |
| ----------------------------------------- | -------- | -------- | -------- |
| Chromium 159.0.8154.6 · trusted CDP touch | 3 / 3    | 3 / 3    | 3 / 3    |
| WebKit 27.2 · 合成 touch PointerEvent     | 3 / 3    | 3 / 3    | 3 / 3    |

Playwright 1.65.2 の WebKit では、標準ドライバの `touchscreen.tap()` が `isTrusted=true` かつ `pointerType=touch` を発火しました。Playwright のタッチAPIはタップのみで、CDP 接続は Chromium 専用です。このホストでは Apple `safaridriver` の iOS セッションも確立できませんでした。WebKit のドラッグ行列は `pointerType=touch` の非 trusted な `PointerEvent` を使い、対象要素のキャプチャ取得だけをテスト内で置き換えました。WebKit の行列が確認する範囲はアプリの追従・復帰・計数・表示です。OS のタッチ配送、実機の入力や性能は PM の実機確認が必要です。 [Playwright のタッチAPI](https://playwright.dev/docs/api/class-touchscreen) · [Apple の iOS WebDriver](https://developer.apple.com/documentation/safari-developer-tools/ios-enabling-webdriver)

両エンジンで機種名の手入力、ブラウザとOS、中央値と最大、推定欠落フレームの表示、タッチでのコピー成功表示を確認しました。Chromium ではクリップボードを読み戻して全文が一致しました。390px と 360px でコピーボタンがスクロール前に収まり、権限を拒否した場合は結果の全文が選択されました。ローカル E2E では再読み込みで機種名が空になることも確認しました。 [タッチ・コピー・エラーの実測ログ](measurement-browser.json)

## 通常開封

同じ固定版の Chromium と WebKit のモバイル設定で通常の Open をタップし、両方で既定のコイン、画像、ORAO 再現シリアル、開封時と一致する Proof の受領 ID を確認しました。Slow result は待機表示を経て同じコインと受領 ID に到達しました。全10操作でコンソールエラー・ページ例外は各0件でした。 [結果と Proof の実測ログ](measurement-browser.json)

| ケース                                                                                                 | 結果                         |
| ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| [Grail](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-grail&lang=en)      | #55 Pontia Dolphin Nymph     |
| [Rare](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-rare&lang=en)        | #15 Tiberra Laureate         |
| [Scarce](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-scarce&lang=en)    | #10 Korvia Owl               |
| [Common](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-common&lang=en)    | #35 Costa Ornia Twin Pillars |
| [Slow result](https://63157378-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-slow&lang=en) | #55 Pontia Dolphin Nymph     |

[Slow result の Proof 画面](measurement-normal-proof.webp)

固定版と同じビルドをローカル Worker で起動し、`opening.spec.ts` と `pack-submission.spec.ts` を Chromium デスクトップ、Chromium モバイル、WebKit モバイルで実行しました。121件合格、11件スキップでした。スキップ条件はブラウザの入力・クリップボード機能と Linux の常時表示スクロールバーです。 [関連 E2E](../../../e2e/opening.spec.ts)

## 公開ビルド除外

`bun run check` は単体113件、`bun run deploy:dry` と `bun scripts/check-public-build.ts` はサーバー99ファイル・クライアント377ファイルの検査に合格しました。公開ビルドを使う `pack-production.spec.ts` は5件合格し、公開ルートから計測や結果指定を起動できず、検証済みの受領データからのみ結果が出ることを確認しました。この作業のアップロード先はレビュー用 Worker の固定バージョンです。 [公開ビルドの検査](../../../scripts/check-public-build.ts) · [公開アプリの E2E](../../../e2e/pack-production.spec.ts)
