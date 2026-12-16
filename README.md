# LUS-117 の証跡（head `173cd5d`）

固定プレビュー: https://c1fe7332-luster-web-pr-preview.yamadaasuma.workers.dev （`/__pr-preview` の sha が `173cd5d`、version `c1fe7332`）。0df7f50 以降はテストだけの変更で、画像と PM の手順の2回は同じアプリの 0df7f50 の固定プレビュー（https://09e38352-luster-web-pr-preview.yamadaasuma.workers.dev）で撮りました。比較の基準は e91ddc2 の固定プレビュー https://069d97fd-luster-web-pr-preview.yamadaasuma.workers.dev です。

## 先読み前の最初の画面（item 488 e7920 の3点）

RSC（`_rsc`）を 1.2 秒止め、押してから2フレーム後と確定後を撮りました（`scripts/shots.ts`）。行は Gacha、Market、Profile の未ログイン・ログイン中・認証確認中です。

- [compare/crops-1440.png](compare/crops-1440.png): 3点とログイン中の Profile の切り抜き（PC1440 Chromium）
- [compare/compare-chromium-1440.png](compare/compare-chromium-1440.png)・[compare/compare-chromium-390.png](compare/compare-chromium-390.png)・[compare/compare-webkit-1440.png](compare/compare-webkit-1440.png)・[compare/compare-webkit-390.png](compare/compare-webkit-390.png): 列は e91ddc2 の最初の画面・確定後、0df7f50 の最初の画面・確定後
- 元の画像は [shots/](shots/)。Gacha・Market・未ログインの Profile は固定プレビューです。ログイン中と認証確認中は、プレビューではログインできないため、同じコミットのローカル公開ビルドで撮りました。ログイン中は署名できないテスト用ウォレット（`?signer=injected`）、認証確認中は `localStorage` に `privy:` のキーを置いて Privy SDK の読み込みを止めた状態です。

## PM の手順（`scripts/run-pm.ts`）

PM の run-code（`measure-pm.js`）の採時をそのまま使い、bases だけ差し替えました。SP390・未ログイン・Gacha → Market → Profile の巡回を30回、間隔 400ms。値は `.click()` 直前から、URL・`#content` の innerHTML の変化・h1/h2 がそろう最初の rAF までの ms です。画面別の列は各10回で、p95 は最大値です（Market の最大は各回の最初の1回）。

| 版 | 回 | 条件 | 全体 p50/p95 | Gacha | Market | Profile | 遷移中 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| e91ddc2 | 12/17 3:40 | none | **26/46** | 27/38 | 37/50 | 17/20 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| e91ddc2 | 12/17 3:40 | rtt150_cpu4 | **67/120** | 74/120 | 67/120 | 26/32 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| e91ddc2 | 12/17 3:40 | rtt400_cpu4 | **61/108** | 68/100 | 61/109 | 26/35 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 0df7f50 | 1回目 | none | **18/32** | 28/32 | 13/24 | 18/33 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 0df7f50 | 1回目 | rtt150_cpu4 | **30/41** | 31/32 | 24/56 | 23/32 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 0df7f50 | 1回目 | rtt400_cpu4 | **28/43** | 30/43 | 26/60 | 22/33 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 0df7f50 | 2回目 | rtt150_cpu4 | **30/40** | 31/40 | 29/59 | 27/35 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 0df7f50 | 2回目 | rtt400_cpu4 | **30/37** | 32/37 | 29/61 | 25/36 | RSC 0・Privy 0・再読込 0・CLS 0・エラー 0 |
| 公開版（testnet） | 参考 | none | **65/99** | 77/99 | 65/2585 | 60/68 | RSC 30・Privy 0・再読込 0・CLS 0・エラー 0 |
| 公開版（testnet） | 参考 | rtt150_cpu4 | **242/284** | 246/270 | 260/317 | 213/231 | RSC 30・Privy 0・再読込 0・CLS 0・エラー 0 |
| 公開版（testnet） | 参考 | rtt400_cpu4 | **493/519** | 495/516 | 497/548 | 464/480 | RSC 30・Privy 0・再読込 0・CLS 0・エラー 0 |

173cd5d の固定プレビューでも1回測り、RTT150 27/39、RTT400 28/39 でした（遷移中の RSC・Privy・再読込・CLS・エラーは 0）。同じ方法で 675edac と c5719e0 も測りました（[pm/](pm/)）。675edac は RTT150 31/44・30/34、RTT400 28/34・29/47。c5719e0 は RTT150 30/57・30/48・27/47、RTT400 29/47・30/37・25/36 です。c5719e0 の 57 を記録した回は、同じセッションの e91ddc2 も p95 120 で、ほかの回（76）より遅い時間帯でした。e91ddc2 を最初に測ったセッションは 59/76・60/80 です。

## 製品ビルドの計測（`e2e/measure-navigation.ts`）

ローカルの公開ビルド（`vite preview`、c5719e0。以降のコミットはこの経路を変えていません）を、同じ Mac・同じ道具で測りました。基準は前回の証跡（evidence/lus-117-e91ddc2 の `v9-cand`、e91ddc2 と同じビルド）です。初回は新しいタブで起動後4秒待ってから押した30回、再訪は30巡です。p50/p95 ms、クリックの `event.timeStamp` から。

- `viewport`: 最初の画面の実物（見出しと画面に入るカードの行がそろい、画像を読み込み済み）を描いた時刻。合否はこの列です。
- `presented`: ブラウザの Event Timing（8ms 単位、ラスタと表示を含む）。別の指標として残します。
- `bodyFull`: 100枚を含む本文全体を描いた時刻。

| 条件 | 訪問 | 画面 | n | 最初の画面 viewport | Event Timing presented | 本文全体 bodyFull |
| --- | --- | --- | --- | --- | --- | --- |
| SP390 RTT150 CPU4x | 初回 | Market | 30 | 35/45 → **37/43** | 40/56 → 48/64 | 144/158 → 113/139 |
| SP390 RTT150 CPU4x | 初回 | Profile | 30 | 11/19 → **15/20** | 16/24 → 16/24 | 33/40 → 32/42 |
| SP390 RTT150 CPU4x | 再訪 | Market | 30 | 12/20 → **16/19** | 16/32 → 16/40 | 82/109 → 67/81 |
| SP390 RTT150 CPU4x | 再訪 | Profile | 30 | 10/19 → **15/21** | 16/16 → 16/24 | 27/37 → 31/37 |
| SP390 RTT150 CPU4x | 再訪 | Gacha | 30 | 13/17 → **17/25** | 16/16 → 16/24 | 98/118 → 73/99 |
| SP390 RTT400 CPU4x | 初回 | Market | 30 | 35/37 → **36/40** | 48/56 → 40/48 | 144/154 → 114/125 |
| SP390 RTT400 CPU4x | 初回 | Profile | 30 | 11/18 → **15/21** | 16/24 → 16/24 | 33/41 → 33/42 |
| SP390 RTT400 CPU4x | 再訪 | Market | 30 | 12/19 → **15/20** | 16/24 → 16/32 | 84/97 → 63/87 |
| SP390 RTT400 CPU4x | 再訪 | Profile | 30 | 13/22 → **12/21** | 16/24 → 16/24 | 28/38 → 26/37 |
| SP390 RTT400 CPU4x | 再訪 | Gacha | 30 | 14/19 → **17/24** | 16/16 → 16/24 | 99/117 → 72/95 |
| PC1440 RTT150 CPU4x | 初回 | Market | 30 | 38/47 → **42/49** | 56/64 → 56/64 | 128/153 → 109/131 |
| PC1440 RTT150 CPU4x | 初回 | Profile | 30 | 10/19 → **14/19** | 16/24 → 16/24 | 32/42 → 30/39 |
| PC1440 RTT150 CPU4x | 再訪 | Market | 30 | 13/17 → **17/20** | 16/32 → 24/32 | 82/99 → 67/75 |
| PC1440 RTT150 CPU4x | 再訪 | Profile | 30 | 15/22 → **11/15** | 16/24 → 16/16 | 31/39 → 26/33 |
| PC1440 RTT150 CPU4x | 再訪 | Gacha | 30 | 14/18 → **18/22** | 16/24 → 16/24 | 74/94 → 59/69 |


- 初回 Market の `viewport` p95 は 43・40・49ms で、3条件とも 50ms 以下です。
- 再訪の `viewport` は p50 で 2〜4ms 遅くなりました。ルーターが同じ押下で動き出し、最初の画面と同じフレームまでの時間を一部使うためです。その代わり `bodyFull` は 15〜25ms 早くなり、PM の手順の値が下がりました。

## 遅かった原因（CPU4倍のトレース）

e91ddc2 では、確定のコミットが新しい画面全体（カード100枚）のスタイルとレイアウトを強制していました（Gacha で style 7ms + layout 27ms）。

1. Vinext のスクロール確認（`handlePotentialScroll`）がコミット直後にレイアウトを読む。→ メニューの push は `scroll: false`（押した時点で先頭へ移動済み）
2. `#content` へのフォーカスがコミット内でレイアウトを強制する。→ 次のアニメーションフレームで行う
3. 確定ごとに全文とすべての価格を書き換える（`updateDisplay`）。→ 言語・通貨・レートが同じなら行わない
4. ページのモジュールがコミット直後に起動し、レイアウトを読む。→ クライアント側の確定ではフレームの後に起動
5. ルーターの起動を1フレーム待っていた。→ 同じ押下で起動（初回だけは、コードを初めて実行して最初の画面を遅らせるためフレームの後）

`scripts/probe.ts`・`trace.ts`・`trace2.ts`・`first.ts` が各段階の採時とトレースです。

## 実ブラウザでの主要導線（173cd5d の固定プレビュー）

Market → Profile → Gacha → Market → コイン詳細 → 戻る（`scripts/journey.ts`、[journey-chromium-1440.json](journey-chromium-1440.json)・[journey-webkit-390.json](journey-webkit-390.json)）。各段階で見出しと選択中のタブが一致、文書の再読込 0、通信先は固定プレビューのオリジンだけ、console のエラー 0 でした（PC1440 Chromium と SP390 WebKit）。

## テスト（[tests/](tests/)）

- 先読み前の3点と認証の3状態の E2E（10件 = 5件 × Chromium・WebKit）は e91ddc2 のビルドで10件とも失敗し（`e91ddc2-final-design-tests.txt`）、修正後に通過します。
- レビュー指摘の2件の E2E は 675edac で失敗し（`675edac-race-tests.txt`）、修正後に通過します。
- 4a0f553 の公開ビルドで check.yml と同じ E2E: test:e2e 118件通過・21件スキップ、page-module（WebKit）3件、sort-filter 40件、wallet-shell と navigation 49件、pack-production（WebKit）5件。レビュー用ビルド（opening・pack-submission・auth-header）は 149件通過・15件スキップ。
