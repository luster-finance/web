# Web の実行環境

## ブラウザと Worker

PR レビュー用のビルドは [専用 Wrangler 設定](../wrangler.pr-preview.jsonc)から別 Worker にアップロードする。[公開手順と権限](PR-PREVIEW.md)を参照。

[Vite 設定](../vite.config.ts) で vinext と Cloudflare Vite プラグインを起動する。開発時は workerd でページと API を実行する。本番ビルドは `dist/client` に公開アセットを、`dist/server` に Worker と配布用 Wrangler 設定を出力する。`bun run start` はビルド済み Worker のローカルプレビューを開く。

Wallet Standard の検出、Solana RPC、署名要求、localStorage はブラウザで実行する。`#wallet-controls` の workerd 用エントリーはサーバーレンダリング時のウォレット SDK 読み込みを防ぐ。

Gacha、Market、コイン詳細、Profile の通常クリックは Vinext App Router で遷移し、`src/app/(site)/layout.tsx` の共通ヘッダーとブラウザ内の Privy セッションを引き継ぐ。各 URL は Worker が個別にレンダリングする。`scripts/vinext-route-commit.ts` は固定バージョンの Vinext が承認した画面更新と履歴復元を `src/route-commit.ts` に通知し、確定そのものは Vinext の順序のまま行う。メニュー押下時のフェードは、同じアダプターが Vinext の `peekSettledPrefetchResponseForNavigation` から返す先読みの確定状態で決める。リンクで開いた画面は、最初のコマからスクロール位置 0 で始める。Vinext は新しい画面の先頭がヘッダーの裏にあっても見えていると判定して位置を残すため、アダプターがその判定を外す。Vinext を更新するときはアダプターを確認し、遷移と戻る・進むを実ブラウザで検証する。

Privy は共有レイアウト直下の同じ要素に一度だけマウントする。ヘッダーの認証枠は高さ 40px で、ゲスト時は幅 96px、認証済みは幅 40px。前回のセッション状態は読み込み中の幅を選ぶために使い、実際のセッションが表示と操作を決める。ヘッダーとモバイルの下部タブは固定し、本文の動きは [DESIGN.md](DESIGN.md) に従う。ウォレットの復元と操作失敗の表示は、通常ビルドと別の `design-review` ビルドで模擬できる。

再読み込みでは、Privyが認証した利用者の登録済みSolanaアドレスで残高とコインを読む。外部ウォレットでログインした利用者は、埋め込みウォレットを持っていても、再読み込みや再訪の後まで同じ外部ウォレットを使う。そのアドレスは利用者のIDと一緒に`localStorage`へ残し、次のログイン、ログアウト、利用者の交代で消す。外部ウォレットへの接続許可は購入時、または複数の登録から口座を決められない時の再接続操作で求める。見積もり、署名、送信の前に、接続中のアドレスが表示に使うアドレスと一致することを確認する。Phantomは接続が切れたことをページへ知らせない場合がある。署名を未許可(エラー4100)として断られた時だけ、覚えている口座を切り離す([src/phantom-wallet.ts](../src/phantom-wallet.ts))。切り離せない時は口座がないものとして扱い、Phantomへ直接つなぎに行く。サインインの文面は、同じ口座につなぎ直せた時に1回だけ頼み直す。購入の取引は頼み直さず、次に押した時につなぎ直し、新しい見積もりから始める。Devnetに切り替えたPhantomは、Privyが既定で作るmainnetのサインインの文面を断る。その時だけ`useLoginWithSiws`でDevnetの文面を1回作り、成功したら画面を1回再読み込みし、保存済みのセッションを読む。Playwrightの`wallet-reload`ビルドはPrivyの認証応答とウォレットだけを模擬する。`phantom-reconnect.spec.ts`は公開ビルドで本物のPrivy SDKを動かし、認証サーバーとPhantomを模擬する(`e2e/phantom.ts`)。実アカウントの作成や購入の署名、送信は行わない。

WebKit はページを離れ始めると、取得中の JS を取り消す。React の部品の失敗をそのまま渡すと画面全体がエラー画面に替わるため、`scripts/vinext-route-commit.ts` が Vinext の `client-reference-loader` の `import` を `src/leaving-imports.ts` で包み、次のページまで元の画面を残す。

| 画面の状態                                   | 動き                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| 離れる途中                                   | 保留のまま、元の画面を残す                                                 |
| 離れかけて残った（停止、空の応答、「戻る」） | 読み込みをやり直す。それも失敗したら1回だけ再読み込みする                  |
| 離れていない                                 | 約0.25秒後にエラー画面を出す                                               |
| 30秒たっても分からない                       | エラー画面を出す。次のページが届く途中かもしれないので、再読み込みはしない |

画面が残るかは、小さな`data:`の画像が0.25秒の間を空けて2回続けて読めるかで決める。間に1回でも失敗したら、離れる途中として扱う。確かめ方と間の長さは `src/document-resume.ts` の `whenDocumentStays` にまとめ、準備の前に押したメニューの印を外すときにも使う。WebKit は一度読めた画像を、離れる途中でも読み込まずにメモリーから出すため、画像の URL は毎回変える。

離れかけて残った画面では、読み込みをやり直す前に、コインの抽選リンクを押した記録を消す。離れる操作を取りやめの合図とみなし、抽選の続きを始めないため。ほかの状態では記録を残す。

再読み込みで開いた画面では、もう一度の再読み込みはせずエラー画面を出す。複数の部品が同時に失敗しても、確かめと再読み込みは1つにまとめる。遅い回線で次のページが30秒より後に届くときは、届くまでエラー画面が見える。移動は続いているので、届けば次のページに替わる。

### メニューの切り替え

Gacha、Market、Profile の RSC は URL、言語、為替レート、抽選の代金だけで決まり、利用者の情報を含まない。`ShellControls` が起動後と画面の確定後に3画面を `router.prefetch(…, { kind: "full" })` で先読みし、Vinext がブラウザのメモリに5分間保持する。キーは `lang` を含む URL。期限が切れると、表示中のタブだけが取り直す。応答の `Cache-Control: private, no-store` は変えていない。

Gacha と Market は、画面に入るカードと、その下150pxまでのカードのコイン詳細も先読みする（`src/edition/coin-grid.ts`）。Gacha の待機動画は約800KBあり、同時に読むと詳細の応答を数百ミリ秒待たせる。そのため動画の `autoplay` は HTML に書かず、最初の詳細の先読みが終わった後に `src/edition/market.ts` が付ける。詳細の応答が返らないときも、先読みを始めて3秒たつと付ける（`DETAILS_WAIT_MS`）。先読みの終わりは、`scripts/vinext-route-commit.ts` が `lusterPrefetchSettled` で知らせる。

メニューを押すと、`src/menu-press.ts` が選択表示を移し、`src/page-frame.tsx` が目的の画面の最初の部分を Worker と同じ部品で描く。ルーターも同じ押下で動き出す。React は最初の部分をそのクリックの終わりに描き、ルーターの画面は分割して描くため、最初の部分が次のフレームに出る。ルーターの最初の移動だけは、そのコードを初めて実行してフレームを遅らせるため、フレームの後に始める。全体を確定すると同じ位置で入れ替わる。それまでに別のタブを押すと前の押下は取り消され、戻る操作では最初に押した時点のスクロール位置に戻る。画面の撮影が最初のフレームを遅らせるため、メニューの移動では View Transition を使わない。押下中に読み込みが終わった元の画面のモジュールは、文書全体から要素を探すため最初の画面にも作用してしまう。そこで押下が取り消されるまで待ち、画面が確定した場合は実行しない。先読みはページのモジュールが動き始めてから始める（モジュールのない画面では起動時から）。

起動が終わる前の押下は、ブラウザが文書ごと移動する。`<head>` に埋め込む `src/menu-press-entry.ts` が、React より先にクリックを受け取り、押したリンクに `data-opening` を付けて次のページまで選択中の見た目にする。`aria-current` は変えない。WebKit は移動を始めると次のページまで画面を描かないため、クリックをいったん止め、印を1コマ描いてから同じリンクを押し直す。先の押下で移動がもう始まっている時は、描画を待たずにそのまま移動する。`ShellControls` がクリックを受け取り始めると `#main-navigation` に `data-routed` を付け、その後の押下は `src/menu-press.ts` だけが扱う。ページが来ないときは次の合図で外す。

| ブラウザ | 印を外す合図                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 共通     | `pagehide`（「戻る」で復元される文書に印を残さない）、`popstate`、別のリンクの押下                                                                     |
| WebKit   | `whenDocumentStays` が、画面が残ったと確かめたとき                                                                                                     |
| それ以外 | 中断を知らせる `navigateerror`。起動時の履歴の置き換えでも届くため、同じ処理の中で `navigate` が続けば残す。空の応答と起動後の停止は届かず、30秒で外す |

確定のコミットでは新しい画面全体のレイアウトを強制しない。押した時点で先頭に移っているため Vinext のスクロール確認（`scroll: false`）を使わず、`#content` へのフォーカスは次のフレームで、ページのモジュールの起動はそのフレームの後に行う。言語・通貨・レートが表示中と同じなら、全文の書き換え（`updateDisplay`）もしない。

最初の部分は確定後と同じ見た目で描く。Gachaの「今すぐ引く」とMarketのチップは`aria-disabled`で、モジュールが引き継ぐまで何も起動しない。Profileの「今すぐ引く」は準備中でも押せ、その1回をGachaの抽選に引き継ぐ。押している間にProfileが確定すると、離すまで最初の部分を手前に残し、確定した画面のモジュールも待たせる(`src/menu-press.ts`の`holdOpening`)。ブラウザは残したボタンで通常どおり`click`を判定する。サインインが切り替わった場合は押下を取り消す。Profileの本文はセッションを含まないため、未ログインの案内と骨組みの両方を持つ。共通シェル(`src/wallet-controls.ts`)がセッションの状態を`html[data-session]`(`unknown`・`in`・`out`)に書き、未ログインと分かっている場合だけ案内を出す。

`src/v3/api.ts` の `latestPool`・`latestPulls` は、最後に受け取った公開の在庫と抽選履歴を返す。表示だけに使い、裏で新しい値を読む。抽選の記録と送信前の確認には使わない。所有コインと残高はウォレットごとに読み、この経路には入れない。抽選の完了時に破棄する。

`bun e2e/measure-navigation.ts <URL> <名前>` は、押してから選択表示、最初の画面、全体の描画までを段階別に測る。`--wallet` は署名できないテスト用ウォレット、`--cdp` はログイン済みの Chrome を使う。

## 設定とデータ

[wrangler.jsonc](../wrangler.jsonc) が Worker 名、カスタムドメイン、互換日、公開アセット、環境変数の正本。API は Worker 上の `cloudflare:workers` から環境を受け取る。`QUOTE_SIGNING_KEY` は Workers secrets に設定し、リポジトリには保存しない。ローカル設定は [.env.example](../.env.example) に従う。

V3のインデックスは`INDEX_DB`(D1)に保存する。`worker/entry.ts`が毎分のcronと`/api/v3/*`を受け、ページと見積もりのAPIはvinextに渡す。`V3_RPC_URLS`はWorker側に設定し、ローカルではWranglerのD1を使う。WorkerのRPCリクエストは`redirect: "error"`を指定する。互換日`2026-12-01`では、`worker/entry.ts`を使う各Wrangler設定で`fetch_redirect_error`を有効にする。

テーブルは [migrations](../migrations) の SQL で作る。Worker は要求の処理中にスキーマを確認しないので、配信の前に適用を済ませる。準備は `bun run db:prepare`（`scripts/prepare-index.ts`）で、マイグレーションの適用、LUS-111 より前の DB に足りない2列の追加、Worker が使う全テーブルと列の確認を順に行う。どの手順も繰り返し実行でき、既存の行は変えない。`bun run dev` と `bun run start` は起動前に同じ準備をローカルの D1 に行い（`scripts/local-index.ts`）、失敗すると起動しない。

- 配信: バージョンをアップロードする前に `bun run db:prepare --remote` を成功させる（[段階配信](DEPLOYMENT.md)の最初の手順）。準備が失敗したら配信に進まない。公開中の Worker はそのまま動く。
- 新しい DB: `wrangler d1 create <名前>` の ID を設定に書き、`bun run db:prepare --remote` を実行する。行は最初の cron か `POST /api/v3/refresh` が入れる。
- 確認: 最後の手順（`worker/v3/schema-check.sql`）は全テーブルと列を、行を読まずに参照する。足りないと終了コード 1 を返す。
- 戻すとき: `wrangler rollback <version-id>`で版を戻す。前後で[未取得と再投入中の照合](#索引の履歴の点検と再投入)を行う。マイグレーションは既存のテーブルと行を変えない。以前のWorkerの`CREATE TABLE IF NOT EXISTS`も同じテーブルをそのまま使う。

列やテーブルを変えるときは、番号付きの SQL を追加する。公開中の Worker がそのまま動く変更だけを先に適用する。

抽選の状態はオンチェーンのチケットと証明の記録にある。ブラウザには、送信する前に署名と有効期限を保存し(`src/gacha/purchase-record.ts`)、再読み込みの後は同じ購入を読み直す。届いた結果が保存済みで未表示なら、その結果から開封を続ける。結果を表示したら、結果の保存と進行中の記録の解除を1回の書き込みで行う。Profileはこの記録を読むだけで、進行中の購入を開けていないパックとして出す。ほかのタブの書き込み(`storage`)と「戻る」での復元(`pageshow`)で読み直す。記録の更新は、タブをまたいで1つずつ行う。更新用の短いWeb Lockは、署名が終わるまで持つ購入のロックとは別で、署名待ちの間も別のタブが結果と返金を保存できる。Safariでは書き込みがほかのタブへ遅れて届くため、書いた後も100ミリ秒だけロックを持つ。

取引に混ぜたブロックの値は、精算の後に2つの RPC の値と照合する(`src/gacha/block-value.ts`)。答えた RPC には聞き直さず、読めなかった RPC だけに約15秒おきに最大6回まで聞く。値がチェーンに残るのは直近512ブロックの間(約3分間以上)なので、どちらかが答えていれば、消えた後は聞かない。消える時刻は、答えに残っている行の数から見積もる。終わらなければ未照合(`unchecked`)で確定する。

パックが出た時は、同じURLの履歴を1つ足して「戻る」を受け止める(`src/edition/pack-opening/back-guard.ts`)。WebKitは最後の操作から時間をおいて足した履歴をブラウザーの「戻る」で飛ばすことがある。最後の操作から9秒を超えて足した履歴は、パックをポインターやEnter、Spaceで押した時に作り直す。Tabでフォーカスを動かしても履歴は変えない。前後の履歴には同じ番号を付け、番号の合う移動だけでパックを残す。

結果の表示や早期終了では補助の履歴を終了済みにし、元の履歴に戻る。すでに元の履歴にいる場合は、再読み込み直後の「進む」でも終了を識別できるよう、終了した履歴の番号を同じタブの`sessionStorage`にも記録する。「進む」で終了済みの履歴に着いても、同じページで余分な「戻る」が必要にならないよう元の履歴に戻す。画面の移動が始まっていれば、その移動を優先する。

### 索引の履歴の点検と再投入

読み取る取引の版の上限は`src/clusters.ts`の`MAX_TRANSACTION_VERSION`で決める。`V3_RPC_URLS`の照会先がいずれも版の上限を超えていると答えた取引は`unsupported-version`、RPCが取引を返さず索引の再試行を使い切ったものは`unavailable`として、内容を空にした行を`v3_events`に残す。Workerのエラーログ`Index transaction not read`には署名(`signature`)、スロット(`slot`)、理由(`reason`)、見つけた経路(`source`。`pool`、`collection`、再投入時は`requeue`)が出る。

未取得の取引をまたぐ移転では、前の持ち主を不明(`null`)とする。抽選の精算(`settle`)で移転したコインの前の持ち主はプールとする。再投入後のcronは古い順に取引を読み、移転の前の持ち主を計算し直す。再投入は何度実行しても記録が重複せず、取引を取得できるまで未取得の集計に残る。

1. 索引の配信後、履歴の警告を見つけた時、再投入後の定期実行で点検する。[Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)で警告レベルを絞り、`Index history checked`を探す。未取得が1件以上の場合や、集計できず`unread`が`null`の場合は警告になる。0件の通常ログを調べる時は警告の絞り込みを外す。`startedAt`で試行の開始時刻、`historyAt`で確定した履歴の時刻、`historyCommitted`で今回の試行が履歴を確定したかを見分ける。種類ごとの件数、最初に記録した時刻、`trigger`も確認する。`$metadata.requestId`で同じ実行の呼び出しログを調べ、`$workers.scriptVersion.id`を照合する。個別の調査には`Index transaction not read`を使う。D1で種類ごとの件数を確かめるには、次のコマンドを使う。

   ```sh
   bunx wrangler d1 execute INDEX_DB --remote --command="SELECT kind, COUNT(*) FROM v3_events WHERE kind IN ('unsupported-version', 'unavailable') GROUP BY kind"
   ```

2. Luster Tech Leadは対象取引を読み取れること、対応したWorkerへの切替、旧版の実行が終わったことを確認する。承認済みの環境で、対応した版と同じリビジョンの[再投入SQL](../worker/v3/requeue-unread.sql)を実行する。まだ読めない`unavailable`は毎分のcronで1件につき約4分を要し、その間は新しい履歴の反映が遅れる。持ち主と在庫のスナップショットは先に更新する。`unavailable`が多い時は`unsupported-version`を先に再投入する。

   ```sh
   # 両方
   bunx wrangler d1 execute INDEX_DB --remote --command="$(cat worker/v3/requeue-unread.sql)"
   # unsupported-versionだけ
   bunx wrangler d1 execute INDEX_DB --remote --command="$(sed "s/, 'unavailable'//" worker/v3/requeue-unread.sql)"
   ```

3. 次の定期実行以降に件数を数え直す。対象の未取得件数が0件になり、元の取引履歴と照合して移転の欠け・重複がなく、後続の所有者も一致した時に復旧と判断する。確認結果をLuster PMへ引き継ぐ。集計が確認できない場合や未解消の対象が残る場合は、次の点検時刻も記録する。

版を切り替える前に、Luster Tech Leadは`v3_events`の未取得と`v3_queue`の再投入中の取引(`address = 'requeue'`)の署名を控える。切替後は、控えた署名を再投入の印の有無にかかわらず、キューの全経路で照合する。次のSQLの`VALUES`を控えた署名に置き換える。`slot`と`address`が`NULL`の行は、該当する署名がキューにないことを示す。

```sql
WITH noted(signature) AS (VALUES ('署名1'), ('署名2'))
SELECT noted.signature, v3_queue.slot, v3_queue.address
FROM noted
LEFT JOIN v3_queue ON v3_queue.signature = noted.signature
ORDER BY noted.signature;
```

再投入中の行に対応するイベントがない場合、イベントの件数だけで復旧と判断しない。切り戻し後に再投入中の行がなくなっても、未取得のイベントが残る取引は点検を続ける。対象を読み取れる版で、その版と同じリビジョンのSQLをもう一度実行し、上の手順で復旧まで確認する。切り戻し先で読み取れない場合は、対応版の再配信までLuster Tech Leadが対象を保持し、次の点検時刻をLuster PMへ引き継ぐ。

### 抽選の見積もり

`GET /api/gacha/status` は受付の状態（`open`・`stopped`・`unavailable`）を返す。`POST /api/gacha/quote` は買い手と request ID を受け取り、精算 Worker の予約が取れた時だけ、90秒で切れる見積もりに署名する。設定が足りない、または読めない時は `unavailable`、回数の上限を超えた時は 429 で `limited` を返す。原因は Workers Logs の `draw-stopped`・`draw-unavailable`・`draw-limited` で確かめる。

画面は8バイトの乱数を送る。request IDは、Workerが署名する期限をリトルエンディアンの8バイトで表し、乱数を続けた16バイト。ブラウザーも署名された見積もりの期限から同じIDを組み立て、署名を求める前に券のアドレスを照合する。契約更新後の公開版は `wrangler.jsonc` で `QUOTE_REQUEST_ID=timed-only` を設定し、更新前から開いたタブが送る旧16バイトの入力には `409` と `LegacyRequestId` を返す。画面はページの再読み込みを案内する。

見積もりの期限が確定済みClock sysvarの時刻より3,600秒を超えて先なら、予約と署名を行わず`QuoteTtlTooLong`を返す。試験者だけに発行する間、公開の受付表示は準備中になり、`DRAW_RENT_RETURN`は設定しない。接続済みの試験者の画面はウォレットの公開アドレスを受付照会に添え、見積もりの発行時にも同じ許可リストを照合する。一般再開時は契約と精算Workerの反映を確認し、`QUOTE_BUYERS=*`、`QUOTE_REQUEST_ID=timed-only`、`DRAW_RENT_RETURN=1`でWebを公開する。公開版の `wrangler.jsonc` はこの3つを設定済み。保管料を返す説明は`DRAW_RENT_RETURN`で切り替え、一般再開後の緊急停止中も表示を保つ。

一般再開後は費用の行で保管料が後で戻ると案内する。返金通知には返金額を表示し、抽選用のアカウントが閉じられた後に保管料が戻ること、買い手側の操作が不要なこと、ネットワーク手数料は戻らないことを本文に記載する。Proofにも保管料が戻る条件を示す。

公開の写しは `GET /ecvrf-proofs/<genesis>/<program>/<ticket>/<purchaseSignature>.json` にある。Web Workerは `ECVRF_PROOFS` で `luster-ecvrf-proofs` の同じキーを読み、保存された本文をそのまま返す。バケットを作成してからWeb、精算Workerの順に配備する。PRプレビューにはこのbindingを渡さない。

Proofを開くと、まず確定済みの取引履歴からProofを組み立てて照合する。履歴だけで組み立てられず、抽選用の両アカウントの閉鎖を確認した時は公開の写しを読む。写しが読めなければ閉鎖イベントからの復元も試す。SDKで購入署名と取引履歴を照合し、写しの不一致と、履歴を取得できない結果を区別する。

未着と判断するのは、期限切れが確定し、署名・券・証明の記録が見つからず、その後に公開の写しの経路が空の404を返した時。確定を知ったのに結果が読めない場合は、署名の状態が示すスロットか、現時点の確定済みスロットを下限として両アカウントを読み直す。結果が読めるまで、記録と署名を残して同じ購入を再確認する。

代金は `src/gacha/draw-price.json` の `lamports` だけで決める。画面と Worker は同じ `drawPrice()` で読む。

| 設定                                                             | 種類            | 内容                                                                                                                           |
| ---------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `SETTLER`                                                        | Service Binding | 精算 Worker `luster-settler` の `SettlerEntrypoint`。RPC の型は [worker/settler-api.ts](../worker/settler-api.ts)              |
| `QUOTE_BUYERS`                                                   | 変数            | 見積もりを出す買い手のアドレス（カンマ区切り）。全員に出す時は `*`。空の値や誤ったアドレスが1つでもあれば、誰にも出さない      |
| `QUOTE_REQUEST_ID`                                               | 変数            | 受け付ける購入番号の形。`timed-only` は8バイトだけ。未設定か `compatible` なら旧16バイトも受ける。ほかの値では、誰にも出さない |
| `DRAW_RENT_RETURN`                                               | 変数            | `1` なら、費用、返金、Proofに、保管料が後で戻る説明を出す。未設定かほかの値なら、費用は戻らないと説明する                      |
| `QUOTE_SIGNING_KEY`                                              | secret          | 見積もりの署名鍵。公開鍵がチェーンの `PaidConfig` の署名者と違えば署名しない                                                   |
| `V3_RPC_URLS`                                                    | secret          | SDK とインデックスがチェーンを読む RPC。既定の値はなく、ない間は読まずに更新の失敗として残す                                   |
| `QUOTE_IP_LIMITER`・`QUOTE_BUYER_LIMITER`・`QUOTE_TOTAL_LIMITER` | rate limiting   | 回数の上限。`QUOTE_BUYERS` が `*` の時は3つとも要る                                                                            |

`SETTLER` の binding があるので、`luster-settler` がない間は配信できない。回数の上限は `wrangler.jsonc` の `ratelimits` で決める。`namespace_id` は Cloudflare のアカウント内で重ならない整数の文字列（例: `"12701"`）にする。

IP アドレス、買い手、全体の順に数え、先に断った分は後の数に入れない。IPv6 は /64 を1つと数える。数は Cloudflare の拠点ごとに分かれ、遅れて反映されるので、`QUOTE_TOTAL_LIMITER` も拠点ごとのおおよその上限になる（[Cloudflare の説明](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)）。厳密な全体の上限にはならないので、それは精算Workerの側で設ける。

### 抽選の SDK

`src/contracts/idl/sdk` は contracts の `client/` の写し。プログラム ID は写した IDL の `address` が正本。ブラウザと索引が読む `src/contracts/clusters.json` の `programId` との一致は単体テストで確かめる。版を替える時は、手元の contracts の clone とコミットを渡して実行する。

```sh
bun scripts/import-contracts-sdk.ts <contracts の clone> <コミット>
```

変わるのは `src/contracts/idl/sdk` だけで、写し元のコミットと各ファイルの blob は `source.json` に残る。写しを手で直すと単体テストが失敗する。

購入の画面、Proof、復元が読む取引の版の上限は、SDK の `maxTransactionVersion` で決まる。索引の `MAX_TRANSACTION_VERSION`（`src/clusters.ts`）と同じ値であることは単体テストで確かめる。

## 検証

`bun run check` は整形、型を使う lint、TypeScript、単体テストを実行する。CI は凍結した Bun lockfile でインストールし、同じ検査、Wrangler の dry-run、変更に応じてビルド済みアプリに対するChromiumとWebKitのテストを実行する。Chromium テストは 2 ページの表示、廃止 URL の 301 転送、読み込み中のレイアウトシフト（低速回線と CPU 4 倍減速で 0.01 以下）を確認する。Devnet に実取引を送るテスト（`purchase.devnet`）は明示依頼があるときだけ実行する。起動方法は [README](../README.md#commands) にある。

[check.yml](../.github/workflows/check.yml)はPRと`release/**`、`main`へのpushで動く。マージと公開に必要な`check`は[変更範囲の判定](../scripts/ci-scope.ts)と選ばれたジョブの成功を確認する。失敗・取り消し・予定外のスキップは通さない。

ドラフトPRでは変更判定、ビルド、テスト、PRプレビュービルドを省き、必須の`check`は「ドラフトPRのため検査していません。」と表示して失敗する。レビュー可能にすると、その時点のコミットで変更に応じた検査とプレビュービルドが始まる。ドラフトに戻すと実行中のPR検査、プレビュービルド、ラベルから起動した全検査を取り消す。

| 段階 | 変更対象                                                               | 検査                                                                                                  |
| ---- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1    | `docs/`のMarkdown、`README.md`、`AGENTS.md`だけ                        | `static`と`build`。翻訳・価格・入金ボタン・リンクの単体試験も`static`で実行                           |
| 2    | 登録済みの画面専用の表示データ1ファイル・1値だけ                       | `static`、`build`、`unit`、`related`。PCと390pxで候補の値が画面に出ることと、隣接する操作の結果を確認 |
| 2    | `tests/`の単体試験だけ(分類自体の試験を除く)                           | `static`、`build`、`unit`                                                                             |
| 3    | 購入、署名、サインイン、ヘッダーのメニューなど                         | `static`、`build`、`unit`、全E2E。独立レビューの案内を表示                                            |
| 4    | 上記以外、異質な変更の混在、共通の依存関係、DB、契約、CI自体、判定不能 | 段階3と同じ全検査。差分を照合できない場合、契約または段階3の変更を含む場合は独立レビューの案内を表示  |

CSSやアニメーション、共有翻訳、コンポーネントの変更は全検査を実行する。見た目が同じでも、押下範囲、フォーカス、ジェスチャーや操作の順番が変わる場合がある。

[`ci-display-surfaces.json`](../scripts/ci-display-surfaces.json)は、変更してよい表示値と、その画面の操作試験を対で登録する。変更前後が通常ファイルで、名前が一致する1個のJSONフィールドに許可済みの値だけが入り、値が実際に変わるときに限り段階2にする。値と試験の登録は全検査で審査する。新規登録では値の利用箇所を調べ、入力、操作の意味・行き先・条件、共有データに影響しない範囲を定める。差分に登録ファイルが2つ以上ある場合や、対象ファイルに別の変更が混ざる場合も全検査に戻す。

- Profileのコイン一覧のページ番号は、区切り`of`と`/`の切替を許可する。候補ビルドの値を照合し、左右のボタンでコイン一覧が20→1→20件に切り替わることを検証する。
- 404画面は、英語の見出し`Page not found`の大文字・小文字の変更を許可する。候補ビルドの見出しとHTTP 404を照合し、同じページ内で英語から日・中・韓へ切り替え、それぞれから英語へ戻ったときの見出し・タイトル・リンクを確認する。「Open the market」を押してMarketに戻れることも検証する。候補値は404本文の英語見出し専用で、タイトル・リンク・各言語の訳文には既存の定義を使う。

登録したspecはPCのChromiumと390pxのWebKitで1件ずつ成功する必要がある。`related`は候補の登録と実際の試験結果を照合し、`check`がそのspecの完了を確認する。全検査でも`routes`の行で登録された試験を実行する。

変更の頻度と待ち時間は別に計測する。#438の初回独立審査では、当時のmainの第1親履歴の83差分のうち、初版の分類でE2Eを省く対象は文書の4件だった。登録を追加しても、その過去差分や今後の短縮時間を計測したことにはならない。実際のPRとmainの待ち時間は別の実施記録に残す。

手動で全検査を要求するにはPRに`full-e2e`ラベルを付ける。レビュー可能なPRでは[ラベル用ワークフロー](../.github/workflows/full-e2e.yml)が同じコミットで全検査を起動する。この追加検査が起動した場合は、通常の`check`と追加の`full-e2e / check`の両方が成功してからマージする。待機中・実行中のジョブが1つでもあればマージしない。ラベルを付けたドラフトをレビュー可能にするか、レビュー可能なPRにラベルを残したままpushすると、通常の`check`で全検査が走る。

PRではcheckoutとGitHubのイベントが同じマージ候補を指し、第1親と第2親がイベントのbaseとheadにそれぞれ一致することを確認する。第1親からの差分件数もGitHubの変更件数と照合する。`main`と`release/**`へのpushでは、更新前の先頭が第1親の履歴にあることを確認し、そこから遡って同じブランチのpushでワークフローと`check`が成功した直近の祖先から差分を取る。実行中のpush検査は次のpushが来ても最後まで続ける。待機中の検査が置き換わっても、その変更は次の差分に含まれる。直近100件のpush検査に該当する祖先がない場合、差分やメタデータを照合できない場合、強制push、対応するspecが存在しない場合は全検査に戻し、独立レビューの案内を表示する。改名は1件として数え、旧名と新名の両方を判定する。

`e2e`の各行は、自分のrunnerでWorkerをビルドして起動し、`tests`のコマンドを上から順に実行する。`server`は、公開ビルドの`public`(5179)、確認用ビルドの`design-review`(5180)、PRプレビューの`pr-preview`(5181)、別のページから始める購入の試験用の`draw-account`(5180)、ウォレット復元試験用の`wallet-reload`(5179)から選ぶ。E2Eのファイルを増やすときは、同じ`server`で所要時間の短い行に追記する。別のビルドが要るときは、起動stepの`case`に1つ、行を1つ足す。`check`の`needs`は変えなくてよい。

必須CIのE2Eは、公開中のデータを読まない。見張る道は3つある。

- Worker: [e2e/serve.ts](../e2e/serve.ts)が、ビルド済みのWorkerを固定のデータで開く。在庫と履歴は試験用のチェーンから索引を作り([index-seed.ts](../e2e/fixtures/worker/index-seed.ts))、RPCと為替の返事も[files.ts](../e2e/fixtures/worker/files.ts)が返す。索引のデータベースは、配信と同じ`scripts/prepare-index.ts`で準備し、失敗したら起動しない。ほかの宛先への`fetch`は失敗し、宛先が`/api/e2e/outbound`に残る。起動確認には記録を消費しない`/api/e2e/ready`を使う。どちらの入口も試験用に写したWorkerにだけ足す。
- 画面: [e2e/test.ts](../e2e/test.ts)の`test`が、手元以外への通信をすべて試験用のproxyに通す。アプリが自分で読む保管料、Privyの公開設定、ウォレットの一覧には[e2e/outside.ts](../e2e/outside.ts)の固定の返事を返す。返事を1つも持たない宛先は、つないだ時点で記録する。試験ごとの返事は、今までどおり`page.route`で書く。
- 試験のコード: `e2e/test.ts`が、Nodeの`fetch`のうち手元以外へのものを断り、転送先も記録する。手元の`GET`と`HEAD`の転送は自動で追う。ほかのメソッドで手元の転送を使う試験は、確認する転送先を明示する。

記録が残った試験は、試験の名前と宛先を出して落ちる。手元のプレビューを指定した時はそのWorkerも確認し、`afterAll`の後にも記録を回収する。外への通信を許す宛先はない。ブラウザーが自分でつなぐ宛先(Chromiumの`accounts.google.com`と、製品版のChromeの`content-autofill.googleapis.com`)は、つないだだけでは落とさず、要求が届いたら落とす。実際に見えた宛先だけを、理由と一緒に`e2e/test.ts`の`ownConnections`に書く。

次の通信は見張れない。どれも今のアプリと試験にはない。使う変更では、見張りも足す。

- 試験のコードの`node:http`、`node:https`、`node:net`
- Workerの`cloudflare:sockets`と`node:net`の接続。`new WebSocket`は失敗するが、記録されない
- 固定の返事を持つ宛先と、`ownConnections`に書いた宛先への、証明書を断る通信(service workerや`ignoreHTTPSErrors: false`のcontext)。通信は失敗するが、記録されない
- `afterAll`が終わり、見張りを片付けた後でWorkerに残った通信。Workerの`fetch`は失敗するが、報告する試験がない
- 固定の返事を持つ宛先への要求のうち、試験が終わってから次の試験が始まるまでに届いたもの。返事がなくても数えない。Playwrightは、`page.route`が答えている途中の要求を、ページを閉じる時に外へ流すため

同じ漏れは、通信中のページを試験の途中で閉じた時や読み込み直した時にも起きる。その場合は試験が落ちる。

新しい宛先を読むアプリの変更では、`e2e/outside.ts`か`files.ts`に返事を足す。`e2e/`のファイルは`test`を`./test`(固定のデータを変える時は`./display-worker`)から読む。Playwrightから直接読むと`bun run lint`が落ちる(動的な`import()`と`require`は見つけられない)。手で動かす`purchase.devnet`と`deployment-stages`は対象外。`BASE_URL`などに配信済みのURLを渡した時は、そのサイトのデータを読む確認なので見張らない。

`browsers`には、その行のprojectが使うブラウザーだけを書く。`design-review`の`desktop-chromium`はrunnerに入っているChrome(`chrome`)で動き、`mobile-chromium`はPlaywrightのChromium(`chromium`)で動く。導入は[専用のaction](../.github/actions/playwright/action.yml)が行い、ブラウザーとUbuntuのパッケージをrunnerのイメージ、Playwrightの版、ブラウザーの組ごとにキャッシュする。[導入スクリプト](../scripts/install-playwright.ts)は1回3分で打ち切り、取得済みのパッケージを残したまま合計3回まで試す。1回目に失敗し、取得元の一覧の2行目以降に`archive.ubuntu.com`があれば、1行目を外して切り替える。やり直すのは導入だけで、テストはやり直さない。

Privyを模擬の実装に置き換えたビルド（`design-review`、`pr-preview`、`draw-account`、`wallet-reload`）のE2Eが失敗したら、traceと画面の画像をActionsの成果物として5日間残す。公開用ビルド（`server: public`の行と`related`）は実際のPrivy SDKを動かすので、ログだけを残す。例外として、`navigation, mobile`で韓国語の404へ切り替える未ログインの試験が失敗した場合は、固定応答を使うmobile WebKitの`trace.zip` 1件だけを5日間残す。新しい種類のserverは、サインインが模擬の実装だと確かめてからworkflowの一覧に加える。リポジトリは公開なので、テストには実行時に作る鍵と模擬データだけを使い、E2Eのjobにsecretを渡さない。

### 開封のレビュー用 Worker

`scripts/design-review/wrangler.pack.jsonc` で既存アプリの `design-review` ビルドを別オリジンに配信する。Worker 側の binding は公開アセットのみ。専用のウォレットアダプターは署名を拒否し、購入は PR プレビューと同じ模擬データ（`scripts/pr-preview/purchase-source.ts`）で動く。フレーム計測は端末内の rAF を使い、機種名と計測値を送信・保存しない。公開ビルドではアダプター、計測コード、状態を選ぶパラメーターが無効になる。

### 2つのコミットの比較

[Compare](../.github/workflows/compare.yml)は、基準と候補のコミットを同じrunnerでビルドし、同じ試験を交互に動かして、試験ごとの成功数と失敗数をjob summaryに出す。ActionsのCompareから**Run workflow**で起動する。どちらも`e2e/serve.ts`の固定データで開く。片方に`e2e/serve.ts`がない時、在庫が空の時、在庫の数が違う時は、比べずに理由を出して失敗にする。

- SHAは、このリポジトリのブランチに含まれる小文字40桁だけを受け付ける。forkや削除済みブランチだけにあるコミットは、ビルドの前に拒否する。
- spec、Playwrightの設定、試験用の依存は、基準の計測でも候補のコミットのものを使う。specが`src/`から読む期待値も候補のものになる。`client-errors.spec.ts`は`src/site-menu.ts`の行番号を照合するので、このファイルが違うコミット同士の比較には使わない。
- `build`は、公開ビルドの`public`か、`/design-review`を使うspec向けの`design-review`を選ぶ。`design-review`は両方のコミットに`scripts/design-review/wrangler.pack.jsonc`が要る。`pr-preview`、`draw-account`、`wallet-reload`のビルド、localnet、Devnetの実取引には対応しない。
- `public`は公開アセット`/brand/favicon.svg`の応答で起動を確認する。`design-review`は`/design-review`を使う。
- 試験の失敗は結果として表に出し、jobは成功のままにする。入力、ビルド、起動、撮影の失敗と、動いた試験が0件の場合はjobを失敗にする。
- 撮影したページの応答が200番台以外のときは、側、パス、HTTPステータスをsummaryに出し、jobは失敗にしない。既定の「Page not found」ページが200で返る場合は、この一覧に出ないので画像で確かめる。
- 画像は1日で消える。保存に失敗してもsummaryの件数は残る。LinuxのWebKitはフォントと描画がmacOSと違うため、見た目の合否には使わない。

### 表示言語と参考為替レート

Market と Profile は Worker で最初の HTML の言語と通貨を決める。言語は共有 URL の `?lang=`、明示選択の cookie、Accept-Language、英語の順。通貨の選択肢はなく、表示言語で決める（英語 USD、日本語 JPY、簡体字中国語 CNY、韓国語 KRW）。以前の版が保存した通貨の cookie は読まない。

表示用の為替は [Frankfurter の ECB データ](https://frankfurter.dev/) から鍵なしで取得する。4 レートの基準通貨 EUR、観測日、正の有限値を検証し、同じ日の値だけを使う。Worker は1時間で再取得し、取得に失敗した場合も観測日から7日未満の値だけを使う。有効な値がない場合は元の円額を表示する。CNY の記号は全言語で CN¥ とする。抽選の代金は為替を使わず、lamports の設定だけで決まる。

Web 専用 GA4 の公開変数 `GA4_MEASUREMENT_ID` と `GA4_FRAME_ORIGIN` は `wrangler.jsonc` の `vars` に置き、本番ホストのみで使う。[有効化条件と検証手順](analytics.md)。

## ブラウザ例外の調査

vinext は hydration 前に `src/instrumentation-client.ts` を読み込む。ブラウザ例外と未処理の Promise rejection は Sentry SDK が、React のルート境界は `src/app/global-error.tsx` が捕捉する。送信先は同じ Worker の `POST /api/client-errors`。Workers Logs で `message = client-error` を検索し、Envelope の `event_id` で絞る。元のファイル・行・列は `frames[].original`（行・列ともに 1 始まり）。対応する map がないフレームには、サニタイズ済みの生成位置が残る。

例外は型・捕捉経路・位置で識別する。任意のメッセージ、DOM の文字列、フォーム値、ウォレット、HTTP ヘッダー・本文は収集しない。操作履歴はクリック、ページ遷移、同一オリジンの fetch・XHR の直近 30 件。既知のパスだけを残し、収集リクエストは除く。Worker は同じ許可リストを再適用し、1 回の POST を 32 KiB・1 イベント・16 フレームに制限する。R2 の参照は最大 4 オブジェクト、各 2 MiB まで。

受信するPOSTは同一オリジンのOriginと`application/x-sentry-envelope`のContent-Typeを持つものに限る。受付件数はCloudflareの拠点ごとの概算で、60秒あたり同一ネットワークから20件、全体で120件を上限とする。

### ビルドと保持期間

Vite の client ビルドごとに UUID を生成する。SDK と `.wrangler/client-errors/build.json` が同じ UUID を持つ。ビルドプラグインは各 JS の hidden map からソース本文を省き、公開出力に書く前に map を `.wrangler/client-errors/<release>/` に取り出す。Cloudflare の assetsignore でも map を除外する。

`wrangler.jsonc` の `CLIENT_ERROR_MAPS` は非公開の R2 に接続する。キーは `client-errors/<release>/_next/static/chunks/<hash>.js.map`。保持期間はアップロードから **30 日**。専用バケットの管理者がカスタムドメインと r2.dev 公開を無効にし、初回に次のルールを追加する。ルールは R2 のバケット設定に保存される。[Cloudflare のライフサイクル仕様](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

```sh
bunx wrangler r2 bucket lifecycle add luster-client-sourcemaps expire-client-errors client-errors/ --expire-days 30
bunx wrangler r2 bucket lifecycle list luster-client-sourcemaps
```

`bun run deploy:dry` はビルドとパッケージングをローカルで行う。テストネット配信は [段階配信手順](DEPLOYMENT.md) に従い、次版の map を同じビルドから、Worker のバージョンの登録や切り替えと並行して登録する。登録が終わるまでのエラーには元の位置が付かないことがある。途中でビルドし直すと release が変わる。失敗時は保存した同じ成果物で登録を再実行できる。固定 PR プレビューは [隔離された設定](PR-PREVIEW.md) で作成する。

### 確認

`BASE_URL=<固定プレビューURL> bunx playwright test client-errors.spec.ts --project=desktop-chromium` は新規 Chromium で合成例外を発生させ、Envelope の送信先・応答・イベント ID・操作順序を確認する。同じコマンドに `OLD_CLIENT_URL=<以前の固定プレビューURL>` を付けると、以前の HTML と JS を現在のオリジンで読み込み、現在の Worker に送る。Cloudflare の Version URL は Workers Logs の対象外。固定 URL でブラウザ送信を確認した後、同じ version ID を配信する専用プレビュー Worker の通常 URL でも実行する。そちらの React 境界の TypeError の ID を Workers Logs で引き、`src/site-menu.ts` の focus 呼び出しの位置を照合する。生成フレームの URL に `.map` を付けて直接 GET し、404 を確認する。[Cloudflare の Version URL の制限](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/#limitations)

マージ後は配信担当者が、本番に配信したバージョンと release を記録し、Market と Profile の本文・コンソール・ネットワークを確認する。本番で自然発生した最初のイベントの ID・復元位置・操作順序を Logs と照合する。合成例外による検証は固定プレビューで実行できる。
