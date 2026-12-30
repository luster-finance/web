# Market からコイン詳細への公開版計測

2026-12-20 12:15–12:17 JST に公開 Market の #51 Arethe Dolphin Nymph を測定した。詳細のデモ価格は $12.38。Wrangler の deployments status は Worker `ece24d98-9774-4b22-802d-7b2def2bbd56` が 100%、デプロイメッセージの Web SHA は `ec892c23bee24b7aad08551d1b4702b5d4c696b4`。作業基点と GitHub の release head も同一だった。

| Chromium 159.0.8154.6 | 試行 | 初動 p50 / p95 (ms) | 主要情報・操作 p50 / p95 (ms) |
| --------------------- | ---: | ------------------: | ----------------------------: |
| PC 1440×1000 初回     |   20 |         65.8 / 97.9 |                   65.8 / 97.9 |
| PC 再訪               |   20 |         35.4 / 67.7 |                   35.4 / 67.7 |
| SP 390×844 初回       |   20 |       101.6 / 137.4 |                 316.3 / 342.7 |
| SP 再訪               |   20 |        84.9 / 103.8 |                 298.3 / 318.1 |

全80試行成功、除外0。分位は nearest rank（p95は各群の19番目）。14論理コアの共有 Mac で1分負荷が24.1～30.5だったため、改善幅を判定する対照群には使えない。[試行ごとの値と負荷](public-baseline.tsv)

## 測定条件

- 匿名の新規 Chromium コンテキストで [Market](https://testnet.luster.finance/market?lang=en) を開き、絞り込みが操作可能になってから450 ms待った。PC はマウス click、SP はタッチ tap。再訪は同じタブで Proof を開いた後、履歴で Market に戻って同じカードを押した。PC と SP の順はラウンドごとに交互。初回は空のブラウザーキャッシュ、再訪は同じブラウザーキャッシュと Vinext メモリ。CPU、回線の人工制限はなし。
- 起点はカードの `pointerdown.timeStamp`。各 animation frame を同じ文書の `performance.now()` で採時した。初動は選択した詳細 DOM が入り、本文の不透明度が 0.05 を超え、SP では詳細スライドも再生を始めたフレーム。これは描画可能なフレームの近似で、物理ディスプレイへの提示時刻は未計測。
- 主要情報は正しい見出し、数値の通貨表示、正しいリンク先の Draw now が同時にビューポートに入り、リンク中央の hit test が通ったフレーム。実測は全件 $12.38。各回に Proof タブの実操作を確認。公開上で Draw now の実行や署名は行っていない。
- 文書・RSC は `private, no-store`、所有権 API は `no-store`。別採取トレースの CF-Ray は NRT。CF-Cache-Status と Worker 内部の為替キャッシュは観測できず、エッジキャッシュは消去していない。
- ブラウザー CPU は各押下前に観測した Chrome・Chromium・WebKit 関連プロセスの CPU 使用率の合計。録画と Playwright トレースは別セッションで収録した。

## 通信と SSR

[同じカード操作の時系列](public-trace.tsv)。詳細用の新規文書は0件。PC 初回は入力から +4 ms に RSC が始まり、+44 ms に受信完了、+64 ms に初動・主要操作が揃った。SP 初回は +24 / +59 / +98 ms、操作可能は +297 ms。既存の SP スライドは200 ms。所有権の API は PC +88 ms、SP +100 ms に始まった。商品名・参考価格・Draw now は RSC の経路にあり、所有権 API はその後の保有状態・履歴に使う。

同一公開版の [詳細直リンク](https://testnet.luster.finance/coins/51?lang=en) をそれぞれ独立した新規コンテキストで開いた。HTTP 200 の文書応答を DOMParser で解析すると、初期本文に商品名、$12.38、Draw now があり、Proof タブはスクリプト実行後に出現して押せた。直接遷移の HTML SSR は確認できた。通常タップには RSC の往復と、その後のクライアント側描画・遷移が効いている。TTFB 内のサーバー描画・ネットワーク・為替取得および indexer の処理時間は分離できていない。

## 修正前の回帰確認

Chromium と WebKit の各 1440 / 390 px で、直リンクの正しい商品・価格・Draw now のヒットテストと Proof 操作を確認した。#51 の応答をブラウザー内で保留し、続けて #52 を押した場合も、保留を解いた後に #52 の Nerissa Dolphin Nymph が表示された。履歴で戻ると4条件ともスクロールは復元された。絞り込みは公開版から「In gacha」が「All coins」に戻る。[各条件の実測](public-regression.tsv)

## 比較用の固定版

[修正前の隔離プレビュー](https://fa91c4b5-luster-web-pr-preview.yamadaasuma.workers.dev/market?lang=en) の Web SHA は `34e53f1ff8c4bf3b9a2d08f8825b2b2bd6c92cd5`、Worker 版は `fa91c4b5-adf7-4082-86dd-d6bb265bdaaf`。公開基点とコミットは異なるが、双方の Git tree は `0e5dab9f89f66559bfcb3a6af76e014ea34194c4`。プレビューは為替取得を固定しており、同じ #51 の英語表記は ¥2,000。この固定版と修正後の固定版を同条件で比較する。公開版のドル価格は上表の公開計測にのみ使う。

追加 E2E の修正前再現は `BASE_URL=https://testnet.luster.finance bun run playwright test navigation.spec.ts -g "the visible Market coin" --project=desktop-chromium`。公開 SHA ec892c2 の Market では操作前に #51 の RSC 応答が来ず、5秒の待機がタイムアウトした。

## 修正後の固定 fixture と回帰

[修正コードの固定版](https://ead7bbea-luster-web-pr-preview.yamadaasuma.workers.dev/market?lang=en) は Web SHA `0fc5fb7038ca226857459458cfe213cef1b973f0`、Worker `ead7bbea-0271-47ef-a4c9-e220d77d11d3`。PR 番号付き URL と固定 URL の両方で `/__pr-preview` の SHA・version を照合した。

固定版とローカルの Workers 起動で、可視範囲の先読み、日本語切替後の別コインの価格、Detail → Back、写真表示などの Playwright 10 件がそれぞれ通った。Vinext 1.4.4 は `kind === "full"` でナビゲーション用の RSC をキャッシュする。Vinext が公開する navigation shim の型で指定し、追加の型アサーションは不要になった。言語が変わったときだけ idle で監視をやり直す。テストは画面外の #10 と所有権 API が先読みされず、スクロール後には選んだ言語の正しい詳細で開けることを確認する。

Chromium と WebKit の 1440 / 390 px で #51 の直リンク、Draw now のヒットテスト、Proof、Market に戻るスクロールと絞り込み、遅延した #51 を追い越す #52 を確認した。修正前と同じスクロール・絞り込み結果。Gacha・Market・コイン詳細・Profile・Trade Demo は全20条件で本文が表示され、各画面で操作できた。コンソール警告・エラー、例外、他オリジン応答、HTTP エラーはいずれも0件。[商品・履歴・連打](fixed-regression.tsv) · [各ページ](fixed-pages.tsv)

以下は左が修正前、右が修正後。表示・動作の記録には固定 fixture を使い、採時は別セッションで行う。

| 幅   | Market / 詳細                                         | 録画                                         | Playwright トレース                          |
| ---- | ----------------------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| 1440 | [Market](market-1440.webp) / [詳細](detail-1440.webp) | [前](before-1440.mp4) / [後](after-1440.mp4) | [前](before-1440.zip) / [後](after-1440.zip) |
| 390  | [Market](market-390.webp) / [詳細](detail-390.webp)   | [前](before-390.mp4) / [後](after-390.mp4)   | [前](before-390.zip) / [後](after-390.zip)   |

[PR の固定版比較表と生データ](https://github.com/luster-finance/web/pull/76#issuecomment-7879833998) に、最終 head の p50・p95、初期通信、早押しを集約する。共有 Mac の負荷条件を満たさなかった観測には区別を付ける。

最終実装では可視カードの監視を Market 本体のページモジュールから起動する。Market が初期化される前の先読みを避け、離脱時は既存の AbortSignal で解除する。経路アニメーションのキャッシュ試験でも、メニュー RSC を対象に件数を数える。
