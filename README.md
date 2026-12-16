# LUS-115 証跡（候補 39bdbb3、基準 8817296）

ローカル製品ビルド（`bun run build` + `vite preview`）を同じマシンで順に起動し、同じスクリプトで記録した。基準は 8817296（LUS-117 受け入れ版）、候補は PR の head。

## 比較動画（左が基準、右が候補）

同じ操作を順に行う: Gacha → Market → Profile → Gacha → コイン → Market（メニュー）→ コイン → 戻る → 進む → 戻るリンク → Gacha → コイン → 戻る → Profile。

- [PC1440 Chromium](videos/compare-chromium-1440.mp4) ・ [SP390 Chromium](videos/compare-chromium-390.mp4) ・ [PC1440 WebKit](videos/compare-webkit-1440.mp4) ・ [SP390 WebKit](videos/compare-webkit-390.mp4)

## コマの比較（上が基準、下が候補、33ms ごと）

| 構成 | Gacha → Market | コイン → Market（メニュー） | Market → コイン | コイン → Market（戻る） |
| --- | --- | --- | --- | --- |
| chromium-1440 | ![](strips/chromium-1440-0.webp) | ![](strips/chromium-1440-1.webp) | ![](strips/chromium-1440-2.webp) | ![](strips/chromium-1440-3.webp) |
| chromium-390 | ![](strips/chromium-390-0.webp) | ![](strips/chromium-390-1.webp) | ![](strips/chromium-390-2.webp) | ![](strips/chromium-390-3.webp) |
| webkit-1440 | ![](strips/webkit-1440-0.webp) | ![](strips/webkit-1440-1.webp) | ![](strips/webkit-1440-2.webp) | ![](strips/webkit-1440-3.webp) |
| webkit-390 | ![](strips/webkit-390-0.webp) | ![](strips/webkit-390-1.webp) | ![](strips/webkit-390-2.webp) | ![](strips/webkit-390-3.webp) |

## 毎フレームの判定（`e2e/capture-motion.ts`、基準 → 候補）

二重写り = 2つの本文、または古い本文のスナップショットが見えるフレーム。空白 = 本文の見出しがないフレーム。最低 opacity は本文（撮影中はスナップショット）。ヘッダー/下タブ差は候補の px。RSC はその操作中の要求数。

| 構成 | 操作 | 二重写り | 空白 | 最低 opacity | View Transition | ヘッダー/下タブ差 | RSC |
| --- | --- | --- | --- | --- | --- | --- | --- |
| chromium-1440 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Gacha → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Market → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Market → coin (Forward) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | Gacha → coin (2) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | coin → Gacha (Back) | 10 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| chromium-1440 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| chromium-1440 | 文書再読込・Privy・console エラー | 0/0/0 → 0/0/0 | | | | | |
| chromium-390 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-390 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-390 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-390 | Gacha → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| chromium-390 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| chromium-390 | Market → coin | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| chromium-390 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| chromium-390 | Market → coin (Forward) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| chromium-390 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| chromium-390 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| chromium-390 | Gacha → coin (2) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| chromium-390 | coin → Gacha (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| chromium-390 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| chromium-390 | 文書再読込・Privy・console エラー | 0/0/0 → 0/0/0 | | | | | |
| webkit-1440 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Gacha → coin | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Market → coin | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Market (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Market → coin (Forward) | 12 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | coin → Market (back link) | 9 → **0** | 0 → 0 | 0.00 → 0.64 | 1 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | Gacha → coin (2) | 10 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | coin → Gacha (Back) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 0 | 0/0 | 0 → 0 |
| webkit-1440 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| webkit-1440 | 文書再読込・Privy・console エラー | 0/0/0 → 0/0/0 | | | | | |
| webkit-390 | Gacha → Market | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-390 | Market → Profile | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-390 | Profile → Gacha | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-390 | Gacha → coin | 3 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| webkit-390 | coin → Market (menu) | 0 → **0** | 0 → 0 | 1.00 → 0.40 | 0 → 0 | 0/0 | 0 → 0 |
| webkit-390 | Market → coin | 6 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| webkit-390 | coin → Market (Back) | 7 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| webkit-390 | Market → coin (Forward) | 6 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| webkit-390 | coin → Market (back link) | 11 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| webkit-390 | Market → Gacha | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| webkit-390 | Gacha → coin (2) | 3 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 1 → 1 |
| webkit-390 | coin → Gacha (Back) | 9 → **0** | 0 → 0 | 0.00 → 0.40 | 1 → 1 | 0/0 | 0 → 0 |
| webkit-390 | Gacha → Profile (after Back) | 0 → **0** | 0 → 0 | 1.00 → 1.00 | 0 → 0 | 0/0 | 1 → 1 |
| webkit-390 | 文書再読込・Privy・console エラー | 0/0/0 → 0/0/0 | | | | | |

戻る・進むの後は Vinext が訪問済み応答と先読みの再利用を取り消すため、その次のメニュー押下（Market → Gacha、Gacha → Profile）は RSC を1件取りに行き、骨組みを opacity 1 で出して動きなしで差し替える。基準も同じ件数。

## 速度（`e2e/measure-navigation.ts`、SP390、未ログイン、各条件 初回10・巡回30、p50/p95 ms、基準 → 候補）

viewport = 押した後に目的の画面の最初の部分が描かれたフレーム（LUS-117 の「最初の画面」）。presented は Event Timing（8ms 丸め）。bodyHalf/bodyFull は実物の本文が opacity 0.5 以上 / 1 になったフレームで、候補は 120ms のフェードの分だけ bodyFull が遅い。

| 条件 | 操作 | n | viewport | selected | presented | bodyHalf | bodyFull |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RTT150・CPU4倍 | first /market | 10 | 34/43 → **35/43** | 34/43 → 35/43 | 40/64 → 48/64 | 111/131 → 116/138 | 111/131 → 169/186 |
| RTT150・CPU4倍 | first /profile | 10 | 14/17 → **14/24** | 14/17 → 14/24 | 16/16 → 16/24 | 30/35 → 30/40 | 30/35 → 140/151 |
| RTT150・CPU4倍 | repeat /market | 30 | 15/18 → **15/22** | 15/18 → 15/22 | 16/32 → 24/40 | 64/75 → 65/85 | 64/75 → 145/161 |
| RTT150・CPU4倍 | repeat /profile | 30 | 12/15 → **13/22** | 12/15 → 13/22 | 16/16 → 16/24 | 25/35 → 28/35 | 25/35 → 141/150 |
| RTT150・CPU4倍 | repeat / | 30 | 17/20 → **17/23** | 17/20 → 17/23 | 16/16 → 16/24 | 70/93 → 73/91 | 70/93 → 149/164 |
| RTT400・CPU4倍 | first /market | 10 | 35/36 → **36/43** | 35/36 → 36/43 | 40/48 → 48/56 | 109/112 → 112/136 | 109/112 → 166/183 |
| RTT400・CPU4倍 | first /profile | 10 | 14/17 → **15/22** | 14/17 → 15/22 | 16/16 → 16/24 | 29/38 → 30/45 | 29/38 → 138/152 |
| RTT400・CPU4倍 | repeat /market | 30 | 15/20 → **15/17** | 15/20 → 15/17 | 16/32 → 24/24 | 65/91 → 61/74 | 65/91 → 147/152 |
| RTT400・CPU4倍 | repeat /profile | 30 | 12/21 → **13/15** | 12/21 → 13/15 | 16/24 → 16/16 | 29/37 → 26/31 | 29/37 → 141/146 |
| RTT400・CPU4倍 | repeat / | 30 | 17/21 → **17/20** | 17/21 → 17/20 | 16/24 → 16/24 | 69/89 → 71/88 | 69/89 → 147/163 |

先読み済みの最初の画面 p95 は候補で最大 43ms（目標 50ms）。

## 旧版で落ちる試験

[base-failing.txt](base-failing.txt) は `e2e/route-motion.spec.ts` を 8817296 のビルドで実行した結果（16件失敗）。生データは `steps/` と `measure/`。
