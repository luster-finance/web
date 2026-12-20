# 最終固定版の商品詳細の実操作と再測定

Web `a6e9ea6bb3ba7509b2faafeb528f0c23d5df097e`、Worker `9f77fe70-7828-479e-afcc-b529e18bd792`。[固定版](https://9f77fe70-luster-web-pr-preview.yamadaasuma.workers.dev/market?lang=en)・[照合用メタデータ](https://9f77fe70-luster-web-pr-preview.yamadaasuma.workers.dev/__pr-preview)・[必須CI](https://github.com/luster-finance/web/actions/runs/50603619471)

## この固定版での再測定

比較版は907834b8（release e217bd71と同一tree）。同じMac上のChromiumで、新規ゲスト・追加待機0 ms、#51の商品名を通常のマウスクリックまたはタップで押した。正しい商品名、¥2,000、Draw nowのhrefと画面可視性、中心座標の実ヒットが揃った最初のフレームを記録した。試行のたびに同じfixtureの二つの固定版をAB/BA順で交代。PC1440×1000・SP390×844、人工CPU・回線制限なし。開始と終了の1分負荷が14を超えた組と失敗がある組を除いてnearest rankのp50 / p95を求めた。単位はms。

| 幅     | 低負荷の組数 |   比較の初動 | 最終版の初動 | 比較の主要操作 | 最終版の主要操作 | 最終版本文→ヒット |
| ------ | -----------: | -----------: | -----------: | -------------: | ---------------: | ----------------: |
| pc-tap |           32 | 79.9 / 215.8 | 27.7 / 112.7 |  112.9 / 399.5 |     78.9 / 180.9 |         0.0 / 0.0 |
| sp-tap |           32 |  110.7 / 137 |  34.5 / 57.5 |  308.1 / 353.7 |     76.6 / 123.9 |           0.0 / 0 |

[回数・失敗・除外と負荷](independent.tsv)・[各組の差](independent-pairs.tsv)・[各試行](independent-samples.tsv)・[同じ試行の文書/RSC・送信終了・TTFB・応答と転送量](independent-requests.tsv)。エッジから先のWorker内部時間はこれらのヘッダーでは分離できない。

## 検証した版と試験の違い

- **fd29a759 / 261c59e9** で、新しい遷移を実装。初回/再訪、0/450 msのカード・メニュー・未押下の960試行を測り、別のブラウザーセッションで初回0 msを128試行再測定した。[全条件・生データ・画像](../live-fd29a75/README.md)
- **1d6a0cc / 0e8e1fff** はE2Eだけの変更。共有機能の58件中57件が成功した。WebKitの文書遷移で実際にはopacityが動いているのに、animationstartイベントが届いた時にはgetAnimations()配列が空で、観測器が1件失敗した。同じ固定版のpageshowで実KeyframeEffectと初値.4を採取し、観測器の修正後にSP Chromium/WebKit各2回がすべて成功した。この版では性能を採時していない。
- **最終版** はDesign文書、製品コメント、単体テスト名、上記観測器を更新。実行分岐とテストの期待値は維持した。通常hookと `bun run check` の単体423件、隔離ビルド、Wrangler dry-runが成功した。回帰と録画を完了し、別セッションで上表を取り直した。比較版の画像は左、候補は右。

最終固定版の実DOMのopacity、通常Back・途中Back、フォーカス復帰、初期HTML・初期化後の実クリックと1回だけのGacha起動を含む選択実行は 50 passed。主要導線の別の選択実行は 3 skipped, 41 passed。フィルターのBack復帰は公開版から同じ挙動で、スクロールは保持し「In gacha」は「All coins」に戻る。

機能枠の終了 2026-12-20T17:47:37.140 JST rc=0、独立採時の終了 2026-12-20T17:48:38.494 JST rc=0。

## 同じSHAのブラウザー回帰と視覚証跡

固定プレビューのPlaywrightは3 skipped, 41 passed。通常のネイティブリンク、商品名・価格／ステータス・余白の押下、Enter、フォーカス、戻る、詳細直リンク、他カードの遅い応答、HTTP失敗・204を確認対象とした。

直接リンク・連打・Backの記録は4環境。5画面を操作した記録20件、ページ例外3件、console error 0件、HTTPエラー0件、異なるオリジンの応答0件、シナリオ例外0件。ネイティブ通信診断12件、操作状態の記録8条件。実機WebKitのタッチ長押し・スクロールは未確認。

[4環境の導線・フィルターとスクロール](journeys.tsv) · [各画面の表示・操作](pages.tsv) · [フォーカス・キャンセル・Grail](gestures.tsv) · [文書失敗・204・正常](native.tsv) · [ソフト遷移失敗](soft-failure.tsv) · [診断の入力・通信](diagnostic.tsv) · [Playwright](e2e.txt)

| PC 1440                                                                                                                                                                                   | SP 390                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![変更前後のカード](pending-1440.webp)                                                                                                                                                    | ![変更前後のカード](pending-390.webp)                                                                                                                                               |
| [一覧と商品](market-1440.webp) · [詳細](detail-1440.webp) · [旧版録画](before-1440.webm) · [候補録画](after-1440.webm) · [旧版トレース](before-1440.zip) · [候補トレース](after-1440.zip) | [一覧と商品](market-390.webp) · [詳細](detail-390.webp) · [旧版録画](before-390.webm) · [候補録画](after-390.webm) · [旧版トレース](before-390.zip) · [候補トレース](after-390.zip) |

画像は左が比較版、右が候補。録画・トレースは採時とは別のブラウザーセッションで取得した。

PCの押下から確定までを0・70・250 msの保持で別撮りした。[フレームごとのカード実幅](confirm-frames.tsv) · [70 ms保持の録画](press-70ms.webm)

Back時の絞り込みとスクロールを個別に確認した。chromium 1440pxで絞り込み In gacha→All coins、スクロールY 302→302、chromium 390pxで絞り込み In gacha→All coins、スクロールY 1227→1227、webkit 1440pxで絞り込み In gacha→All coins、スクロールY 303→303、webkit 390pxで絞り込み In gacha→All coins、スクロールY 1227→1227。

## WebKit 1440pxで観測した2点

- 商品詳細から同じタブのProfileへ文書移動した試行に、Gacha・Market・ProfileのRSCについて `due to access control checks` のpageerrorが3件あった。表示されたリンクと応答は同一originで、5画面すべてがHTTP 200、Profile本文とPulls操作も成功した。この収録は各GETの中断時刻・拒否元を個別に採っておらず、製品回帰との因果は未確認。
- PC WebKitのカードで押下を保持したとき、220 ms後の補助サンプルはscale 0.990789、hover枠は維持した。補助判定（0.99未満）はfalse。押下確定後は0.98で、解除・中断・キーボード・モーション軽減の回帰は通過した。

### 同じ経路でのWebKit対照

17:51 JSTに単一のPC WebKitで、比較A→最終B、B→Aを交代させた。新しいゲストコンテキストでGachaのodds、MarketのIn gacha、#51のProof、ProfileのPullsを順に操作した。各版4回、全8件でProfile到達。要求開始・応答ヘッダー・終了・失敗、メインフレームcommit、pageerrorとconsoleを同じmonotonic clockで記録した。pageerror、console error、requestfailedは両版とも0。例外を記録した元の1試行は残しており、元の3本の応答・中断と因果は特定できない。[元の記録](profile-original.tsv)・[全8試行の通信とcommit](profile-control.tsv)・[比較版のProfile](profile-A-0.png)・[最終版のProfile](profile-B-0.png)

同じ最終固定版で、PC WebKitのポインターをカードに押し続け、実際のtransformトランジションのfinishedを待った。観測開始から213 msで終了し、:activeのままscale 0.98だった。[完了時のカード](webkit-active-settled.png)。担当のブラウザー・Worker・ビルドは17:51:40 JSTに全停止した。
