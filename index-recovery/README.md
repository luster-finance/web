# 在庫の更新と通常閲覧

実装は 8ac3c12f841c436ee8f4d4388463ac855c02a28a。すべての時刻は2026年12月11日（JST）。

## ブラウザ

| 対象 | トップ・Market・単品・Profileのconsole error | 閲覧中の更新POST |
|---|---|---|
| [変更前のWebKit](old-webkit.json) | 1・1・0・0 | トップ、Marketで各1回。ともに502 |
| [変更後のChromium](submit-chromium.json) | 0・0・0・0 | 0 |
| [変更後のWebKit](submit-webkit.json) | 0・0・0・0 | 0 |

各画面を新規セッションで開き、通信完了後にconsoleとHTTP応答を集計。Marketは取得からの経過時間と「Last indexed odds: 1/97」を表示。トップの取得時刻の補足から「owners are current」を削除し、読み取ったslot・経過時間・失敗理由は保持した。画像は左が変更前、右が変更後。

[PCの表示](labels-1440.webp) ・ [スマホの表示](labels-390.webp) ・ [以前の補足](before-labels.json) ・ [修正後の補足](submit-labels.json)

## 本番とプレビューの更新経路

Wranglerの `triggers deploy --dry-run --show-diff` で現在の設定を読み取った。本番は毎分cronと差分なし。固定URLの親Workerは毎分cronが追加差分で表示され、登録は0件。Versionのアップロードによるcron登録・本番配信は行っていない。

[本番の設定照合](release-schedule.txt) ・ [プレビューの設定照合](preview-schedule.txt)

本番D1の最終成功は11:29:37・slot 531753303、プレビューD1は15:43:30・slot 531816819。どちらも残数97。観測中に本番の直近失敗時刻は進み、上流の429・403等が残った。過去の最終成功時刻だけでは、cronと明示POSTのどちらがその成功を起こしたかは識別できない。プレビューの更新は担当者の明示POSTまたは抽選確定後の既存POSTで行える。

[観測開始時](observed-first.json) ・ [両環境の再読取](observed-last.json) ・ [旧版の明示更新](old-explicit.json) ・ [同じWorkerロジックの更新失敗](fixed-explicit.json) ・ [先行版での更新試行](final-explicit.json) ・ [更新中の観測](lease-observation.json)

同じインデクサーの先行版の明示更新は、実行中のリースに対して200/skipped。リース解放後の応答はHTTP 502、前後のslotは 531816819 → 531816819。[リース解放後の応答](final-run.json)

本番とプレビューで在庫更新を完了するには、既存のWorkerからDevnet RPCのgetMultipleAccounts（100枚）とgetAccountInfo（プール）の両方が成功する必要がある。閲覧GETは保存済みの取得時刻を進めない。

## 失敗からの回復

ローカルで最終SHAのビルド済みWorker、D1、WebKitを使用し、RPC応答だけをテストデータに切り替えた。実際のscheduledハンドラを経由し、初回成功（slot 1000・100枚）→HTTP 403で旧snapshot保持→次の成功（slot 1010・99枚）を確認。Marketを開いたまま、取得済み確率1/100から新しい確率1/99になり、7番がDrawnに変わった。ブラウザの更新POSTは0件。

[Worker・D1・WebKitの観測値](submit-recovery.json) ・ [最終SHAのCI](https://github.com/luster-finance/web/actions/runs/48737697913)

最終固定版のPlaywrightはChromium・WebKit各7件成功。通常の3経路、確率・欠損・稼働中の再読取、移転後の受領者と現在の所有者、3サイズの承認からProfile履歴の受領証明までを検証した。

最終固定版の明示POSTのHTTP応答は 502（upstream）、前後の在庫slotは 531816819 → 531816819、残数は97。詳細は[最終固定版の実測](submit-explicit.json)。

途中の候補edbfeb3・WebKit 390×700で初回Drawを一度取りこぼした。旧e04cb6cで同額の残高応答を押下中に返すと再現し、在庫応答でも同じ表示のボタンが置換されることをブラウザで確認した。最終版は入力中の操作を維持し、どちらの応答でも最初のクリックでApproveへ進む。[旧版](base-race.json) ・ [最終版](submit-race.json)
