# web PR #44 の確認記録

最終 head は `a96aa887ce32dc50c57603cc708a9d41ea61f811`（基点 `39d46cc`、release/testnet-v3-8857e596）。確認は 2026-12-11 UTC に行った。コミットは3つで、skill（`2e8a89d`）、LUS-82 の既存動作を固定する試験（`eb79fe6`）、Profile の行の修正と回帰試験（`a96aa88`）。

## 1. アプリの不具合：Profile > Pulls の行

出典は Design Lead Item 349（e4600、web #38 の後）。Profile > Pulls では各行のコイン名だけが押せる（93×21px）。行のほかの場所を押してもシートは開かない。Linear に該当する issue はない。

再現と確認には、既存の注入テスト用ウォレット（`?signer=injected`、接続のみ、署名すると例外）と、`localStorage` に入れた記録済みの抽選（`recordedDraw`、#10）を使った。サインイン、署名、支払い、抽選、オンチェーンの変更はない。行の空白部分（幅の70%、高さの中央）を PC ではクリック、スマホではタップした。

| | 基点 `39d46cc` / パイロット `4530c20` | 修正 `a96aa88` |
| --- | --- | --- |
| 回帰試験（Chromium・WebKit） | 両エンジンとも失敗。行を押しても `Draw result` が開かない | 両エンジンとも成功 |
| 当たり判定（`capture.json`） | ボタン 93×21 のみ | 行全体（PC 1198×64、スマホ 356×64） |
| 行を押した後 | シートは閉じたまま | `Draw result` と Proof が開く |

赤の実線はキーボード操作先（コイン名のボタン）、青の破線は押して反応する範囲、赤い点は押した位置。

| | PC 1440（Chromium） | スマホ 390（WebKit） |
| --- | --- | --- |
| 修正前：操作先 | ![](profile-row/before-target-1440.jpg) | ![](profile-row/before-target-390.jpg) |
| 修正前：行を押した後 | ![](profile-row/before-after-press-1440.jpg) | ![](profile-row/before-after-press-390.jpg) |
| 修正後：操作先 | ![](profile-row/after-target-1440.jpg) | ![](profile-row/after-target-390.jpg) |
| 修正後：行を押した後 | ![](profile-row/after-after-press-1440.jpg) | ![](profile-row/after-after-press-390.jpg) |

ログは [基点](logs/profile-row-before-base.log)・[パイロット](logs/profile-row-before-pilot.log)・[最終 head](logs/local-final-head.log)。各 report も `logs/` にある。撮影スクリプトは [tools/pulls-capture.ts](tools/pulls-capture.ts)。

関連する経路試験（routes・preferences・controls）を両エンジンで実行した。Chromium はすべて成功した。WebKit の失敗7件のうち6件は CDP を使うため Chromium 専用の試験で、1件（コインシートの余白）は基点 `39d46cc` の WebKit でも同じく失敗する。CI はこれらを Chromium だけで実行する。[記録](logs/suites-both-engines.log)

## 2. LUS-82：既存動作を固定する回帰試験

LUS-82 は release で既に正しく動き、基点では再現しない。追加した試験は既存動作を固定するだけで、修正ではない。未コミットの変異（`loadIndex` が常に `render()` を呼ぶ）で両エンジンとも失敗することは、この試験が退行を検出できることを示すだけ。[画像](lus82/)・[ログ](logs/lus82-mutation-4530c20.log)

## 3. skill：ビルドの来歴

`a052235` では、未追跡の public ファイルが配信されていても `doctor` が `ok: true` を返した。`4530c20` 以降は `modified-inputs` を返して、そのファイルを挙げる。[修正前](logs/provenance-before-a052235.log)・[修正後](logs/provenance-after-4530c20.log)

## 固定プレビュー

https://253322d7-luster-lus69-preview.yamadaasuma.workers.dev （version `253322d7-9145-4841-97bb-b10a52351012`、tag は最終 head、専用 D1、ルート・cron・secret なし）

行の試験と既存の Profile 試験を含む6件の経路試験を両エンジンで実行し、すべて成功した。プレビュー上でも、行を押すと PC・スマホとも `Draw result` と Proof が開いた。5画面を 1440・390 で開いた10件は、いずれも最終 URL がプレビューのオリジンのままで、console の warning/error、pageerror、同一オリジンの 4xx/5xx は0件だった。[preview.log](logs/preview.log)

| | PC 1440 | スマホ 390 |
| --- | --- | --- |
| 行の操作先 | ![](preview/profile-row-target-1440.jpg) | ![](preview/profile-row-target-390.jpg) |
| 行を押した後 | ![](preview/profile-row-after-press-1440.jpg) | ![](preview/profile-row-after-press-390.jpg) |
| Profile | ![](preview/profile-lang-en-1440.jpg) | ![](preview/profile-lang-en-390.jpg) |
| トップ | ![](preview/top-lang-en-1440.jpg) | ![](preview/top-lang-en-390.jpg) |
| Market | ![](preview/market-lang-en-1440.jpg) | ![](preview/market-lang-en-390.jpg) |
| コイン #62 | ![](preview/top-coin-62-lang-en-1440.jpg) | ![](preview/top-coin-62-lang-en-390.jpg) |
| 売買デモ | ![](preview/trade-demo-lang-en-1440.jpg) | ![](preview/trade-demo-lang-en-390.jpg) |
