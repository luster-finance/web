# LUS-115 証跡（候補 d7560bb、製品コードは b3f6231 と同一、基準 8817296）

ローカル製品ビルド（`bun run build` + `vite preview`）を同じマシンで順に起動し、同じスクリプト（`e2e/capture-motion.ts`、`e2e/measure-navigation.ts`）で記録した。固定プレビュー https://4c951263-luster-web-pr-preview.yamadaasuma.workers.dev （b3f6231）でも同じ経路を実行した。d7560bb の固定プレビューは https://14d958c5-luster-web-pr-preview.yamadaasuma.workers.dev 。

## 比較動画（左が基準、右が候補）

経路: Gacha → Market → Profile → Gacha → コイン → Market（メニュー）→ コイン → 戻る → 進む → 戻るリンク → Gacha → コイン → 戻る → Profile。

- [PC1440 Chromium](videos/compare-chromium-1440.mp4) ・ [SP390 Chromium](videos/compare-chromium-390.mp4) ・ [PC1440 WebKit](videos/compare-webkit-1440.mp4) ・ [SP390 WebKit](videos/compare-webkit-390.mp4)

## コマの比較（上が基準、下が候補、33ms ごと）

| 構成 | Gacha → Market | コイン → Market（メニュー） | Market → コイン | コイン → Market（戻る） |
| --- | --- | --- | --- | --- |
| chromium-1440 | ![](strips/chromium-1440-0.webp) | ![](strips/chromium-1440-1.webp) | ![](strips/chromium-1440-2.webp) | ![](strips/chromium-1440-3.webp) |
| chromium-390 | ![](strips/chromium-390-0.webp) | ![](strips/chromium-390-1.webp) | ![](strips/chromium-390-2.webp) | ![](strips/chromium-390-3.webp) |
| webkit-1440 | ![](strips/webkit-1440-0.webp) | ![](strips/webkit-1440-1.webp) | ![](strips/webkit-1440-2.webp) | ![](strips/webkit-1440-3.webp) |
| webkit-390 | ![](strips/webkit-390-0.webp) | ![](strips/webkit-390-1.webp) | ![](strips/webkit-390-2.webp) | ![](strips/webkit-390-3.webp) |

## 毎フレームの判定（ローカル製品ビルド、基準 → 候補）

二重写り = 2つの本文、または古い本文のスナップショットが見えるフレーム。空白 = 本文の見出しがないフレーム。最低 opacity は本文（撮影中はスナップショット）。View Transition の列の右は候補の新本文スナップショットの開始キーフレーム（ブラウザが描けなかった場合も向きを確かめるため）。フェードは候補で新しく始まった 120ms の CSS animation の数。ヘッダー/下タブ差は候補の px（撮影中は表示中のスナップショットの位置と濃さも比べる）。RSC はその操作中の要求数。

| 構成 | 操作 | 二重写り | 空白 | 最低 opacity | View Transition | フェード | ヘッダー/下タブ差 | RSC |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| chromium-1440 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Gacha → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Market → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Market → coin (Forward) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| chromium-1440 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| chromium-1440 | Gacha → coin (2) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Gacha (Back) | 10 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-1440 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| chromium-1440 | 文書再読込/Privy/console エラー | 0/0/0 → 0/0/0 | | | | | | |
| chromium-390 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-390 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-390 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-390 | Gacha → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| chromium-390 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| chromium-390 | Market → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| chromium-390 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 0 → 0 |
| chromium-390 | Market → coin (Forward) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 0 → 0 |
| chromium-390 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 1 → 1 |
| chromium-390 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| chromium-390 | Gacha → coin (2) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| chromium-390 | coin → Gacha (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 0 → 0 |
| chromium-390 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| chromium-390 | 文書再読込/Privy/console エラー | 0/0/0 → 0/0/0 | | | | | | |
| webkit-1440 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Gacha → coin | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Market → coin | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Market → coin (Forward) | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | coin → Market (back link) | 9 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| webkit-1440 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| webkit-1440 | Gacha → coin (2) | 10 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Gacha (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-1440 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| webkit-1440 | 文書再読込/Privy/console エラー | 0/0/0 → 0/0/0 | | | | | | |
| webkit-390 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-390 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-390 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-390 | Gacha → coin | 3 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| webkit-390 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 1 | 0/0 | 0 → 0 |
| webkit-390 | Market → coin | 6 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| webkit-390 | coin → Market (Back) | 7 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 0 → 0 |
| webkit-390 | Market → coin (Forward) | 6 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(24px) | 0 | 0/0 | 0 → 0 |
| webkit-390 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 1 → 1 |
| webkit-390 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| webkit-390 | Gacha → coin (2) | 3 → **0** | 0 → 0 | 0.00 → 0.41 | 1 → 1 translate(24px) | 0 | 0/0 | 1 → 1 |
| webkit-390 | coin → Gacha (Back) | 9 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 translate(-24px) | 0 | 0/0 | 0 → 0 |
| webkit-390 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0 | 0/0 | 1 → 1 |
| webkit-390 | 文書再読込/Privy/console エラー | 0/0/0 → 0/0/0 | | | | | | |

戻る・進むの後は Vinext が訪問済み応答と先読みの再利用を取り消すため、その次のメニュー押下（Market → Gacha、Gacha → Profile）は RSC を1件取りに行き、骨組みを opacity 1 で出して動きなしで差し替える。基準も同じ件数。

## 固定プレビュー（b3f6231、4c951263）の同じ経路

| 構成 | 二重写り | 空白 | ヘッダー/下タブ差 | 再読込/Privy/console エラー |
| --- | --- | --- | --- | --- |
| chromium-1440 | 0 | 0 | 0/0 | 0/0/0 |
| chromium-390 | 0 | 0 | 0/0 | 0/0/0 |
| webkit-1440 | 0 | 0 | 0/0 | 0/0/0 |
| webkit-390 | 0 | 0 | 0/0 | 0/0/0 |

同じ固定プレビューを Chromium 1440 と WebKit 390 で開き、Market → Profile → Gacha → コイン → 戻る → Market → コインの見出しが行き先と一致すること、全要求（65件）が固定プレビューの origin だけであること、console エラー 0 を確認した（[Chromium 1440](chromium-1440-coin.png)、[WebKit 390](webkit-390-coin.png)）。

## 速度（SP390、未ログイン、各条件 初回10・巡回30、p50/p95 ms、基準 → 候補 b3f6231）

viewport = 押した後に目的の画面の最初の部分が描かれたフレーム（LUS-117 の「最初の画面」）。presented は Event Timing（8ms 丸め）。bodyHalf/bodyFull は実物の本文が opacity 0.5 以上 / 1 になったフレームで、候補は 120ms のフェードの分だけ遅い。

| 条件 | 操作 | n | viewport | selected | presented | bodyHalf | bodyFull |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RTT150・CPU4倍 | first /market | 10 | 34/43 → **35/45** | 34/43 → 35/45 | 40/64 → 48/56 | 111/131 → 110/129 | 111/131 → 168/175 |
| RTT150・CPU4倍 | first /profile | 10 | 14/17 → **15/24** | 14/17 → 15/24 | 16/16 → 16/24 | 30/35 → 30/42 | 30/35 → 139/156 |
| RTT150・CPU4倍 | repeat /market | 30 | 15/18 → **15/18** | 15/18 → 15/18 | 16/32 → 24/40 | 64/75 → 63/72 | 64/75 → 146/155 |
| RTT150・CPU4倍 | repeat /profile | 30 | 12/15 → **12/17** | 12/15 → 12/17 | 16/16 → 16/16 | 25/35 → 29/34 | 25/35 → 143/149 |
| RTT150・CPU4倍 | repeat / | 30 | 17/20 → **17/20** | 17/20 → 17/20 | 16/16 → 16/16 | 70/93 → 71/84 | 70/93 → 148/162 |
| RTT400・CPU4倍 | first /market | 10 | 35/36 → **35/36** | 35/36 → 35/36 | 40/48 → 40/56 | 109/112 → 111/120 | 109/112 → 167/176 |
| RTT400・CPU4倍 | first /profile | 10 | 14/17 → **15/18** | 14/17 → 15/18 | 16/16 → 16/16 | 29/38 → 30/40 | 29/38 → 141/152 |
| RTT400・CPU4倍 | repeat /market | 30 | 15/20 → **15/21** | 15/20 → 15/21 | 16/32 → 24/32 | 65/91 → 63/82 | 65/91 → 146/160 |
| RTT400・CPU4倍 | repeat /profile | 30 | 12/21 → **13/17** | 12/21 → 13/17 | 16/24 → 16/16 | 29/37 → 27/34 | 29/37 → 142/147 |
| RTT400・CPU4倍 | repeat / | 30 | 17/21 → **17/19** | 17/21 → 17/19 | 16/24 → 16/16 | 69/89 → 73/86 | 69/89 → 149/160 |

## 試験

- [base-8817296-failing.txt](tests/base-8817296-failing.txt): 最初の `e2e/route-motion.spec.ts` を基準で実行し16件失敗。
- [old-head-39bdbb3-interruptions.txt](tests/old-head-39bdbb3-interruptions.txt): 中断・連打・途中の戻る/進むの試験を最初の PR head 39bdbb3 で実行し15件失敗（252122d 以降で修正）。
- [linux-playwright-1.65.2-d7560bb.txt](tests/linux-playwright-1.65.2-d7560bb.txt): 公式 Linux Playwright 1.65.2 コンテナで `route-motion.spec.ts` 74件通過・2件スキップ（SP 専用）。
