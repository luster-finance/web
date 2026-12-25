# テストネットの段階配信

Cloudflare は HTML と静的ファイルのリクエストごとに、その時点で有効な Worker とアセットを選ぶ。旧版と新版が混在する時間に備え、両版の `/_next/static/` を持つ旧コードの **bridge** を先に配信し、同じ静的ファイルを持つ新コードの **next** に切り替える。 [Cloudflare のバージョン混在](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)

## 公開する

公開を担当するmacOSまたはLinuxの環境で、リポジトリと依存を準備する。GitHub CLIとWranglerには、対象のCIを読める認証とWorkerの配信・非公開sourcemap登録に必要な認証を設定する。Wranglerはログイン済みの認証と標準の環境変数を使える。PlaywrightのChromiumとWebKitも準備する。

| 環境変数                   | 設定                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LUSTER_RELEASE_STORE`     | 閲覧を制限した、永続するフォルダーの絶対パス。公開・切り戻し・印の操作はすべて同じ保管場所を使う。排他ロックが機能するローカルファイルシステムに置く。                                                                                                                                                                                                    |
| `LUSTER_RELEASE_OBSERVERS` | 観測地点のJSON配列。各要素に記録用の `name`、期待するCF-Rayの拠点コード `colo` を指定する。別拠点で読む場合は `ssh` にSSHの接続先を指定する。接続先にNode.js 24以上が必要。端末から読む地点では `ssh` を省く。1地点以上を指定し、全地点で照合する。                                                                                                       |
| `LUSTER_RELEASE_HEAVY`     | 任意。受け取ったコマンドと引数を実行するラッパーの実行ファイル。依存のインストール、ビルド、ローカル確認にだけ使う。順番は最長60分待ち、処理時間の上限は、順番が来てコマンドが始まってから数える。ラッパーは同じ端末でコマンドを動かし、出力と終了コードを返し、SIGTERMを受けたら中の処理を止める。公開のコマンド全体は重い処理用のラッパーの外から呼ぶ。 |

```sh
bun run release --target
bun run release
bun run release <40桁SHA> --page /変更画面
bun run release --dry-run <40桁SHA>
```

公開するのは、次をすべて満たす一番新しいコミット。新しさは時刻ではなく、対象ブランチの履歴の順で決める。

- 対象ブランチの履歴に含まれる。
- そのコミット自身のpushで動いた `check.yml` が成功し、`check` ジョブも成功している。取り消し、失敗、実行中、実行なしのコミットは選ばない。
- 公開中のコミットより新しい。

CIの完了は待たない。先頭の検査が実行中なら、その前の合格したコミットを公開する。該当するコミットがなければ、理由と未公開のPRを表示して終了12を返す。公開中のコミットが先頭なら成功で終了する。SHAを渡すと、選ばれたコミットと一致する時だけ公開し、違えば終了12を返す。前の版へ戻す時は[中断と切り戻し](#中断と切り戻し)の手順を使う。

別の公開が動いていれば最長6時間待ち、終わった後に対象を選ぶ。印を待った後も選び直す。選んだ後に先頭が進んでも、選んだコミットの公開を続ける。記録と出力には、今回公開したPRと、選んだコミットより後の未公開のPRを分けて残す。

自動実行は `--target` の出力を読み、そのブランチに向いたPRのマージ後、pushの `check.yml` が終わった時に `bun run release` を呼ぶ。対象をmainに移す時は[公開元の定義](../scripts/release/process.ts)の `targetBranch` を変更する。外部の自動実行が固定のcheckout先を指定していればmainに更新し、mainへのpushで `.github/workflows/check.yml` の `check` ジョブが動くようにする。保管場所と印は引き続き同じものを使う。

1. Cloudflareで現在100%の版を調べ、そのIDで保管した `dist` のSHA-256を照合する。公開中のコミットが対象ブランチの履歴にあることを確認し、公開するコミットを選ぶ。
2. domain、cron、workers.dev、Preview URLsを照合する。D1やWorkerのmigrations、vars・secret・bindingの名前やbindingの設定に差分があれば、その名前を表示して止まる。準備を済ませた担当者が、表示された名前を1つずつ `--approve migration:<名前>`、`--approve vars:<名前>`、`--approve secrets:<名前>`、`--approve bindings:<名前>` で指定した場合に進む。必要なリモートD1の準備は担当者が別途行う。計測の公開変数 `GA4_MEASUREMENT_ID` と `GA4_FRAME_ORIGIN` は承認なしで追加できる。どちらかが[wrangler.jsonc](../wrangler.jsonc)にない、または空なら、足りない名前を表示して止まる。
3. 独立したcheckoutで公開用のビルドを1回行う。旧コードに両版の静的ファイルを持たせたbridge、新コードに同じ静的ファイルを持たせたnext、nextから `QUOTE_BUYERS` を外したstopを作る。bridgeには計測の2つの値をnextから写し、3版とも値がそろっていることを確認する。ローカルのWorkersでファイルの共存、在庫、主要な画面とログインのメール入力を確認する。これと並行して非公開sourcemapを登録し、bridge、next、stopを順にアップロードして読み直す。タグは `<rollout_id>-bridge`、`<rollout_id>-next`、`<rollout_id>-stop`。
4. 両方の確認が通ったら、配分と最後の登録版が開始時のままで、選んだコミットが対象ブランチの履歴に残っていることを読み直す。bridgeを100%にし、配分を読み直して全観測地点でアセットを照合する。合わないファイルは最長120秒読み直す。nextも同じ手順で確認し、計測の2つの値がページに入っていることと、ChromiumのPC 1440とスマホ390で主要画面と、繰り返し指定できる `--page` の画面を確認する。画面の確認では計測フレームとGoogleへの通信を止め、GA4に記録を送らない。
5. 版ID、配分、公開したPRと未公開のPR、各段の時刻と結果、マージからの経過時間を保管場所内の `runs/<rollout_id>/release.json` に記録する。同じフォルダーに画面の画像を置き、実際に登録した `dist` と照合表を版IDごとに `versions/` に保管する。登録が途中で止まった場合、次の実行は新しいIDで3版を登録する。公開の成功後に不要なcheckoutとdistを片付ける。公開中の版とその切り戻し先・stop、直近10回の公開、未完了の記録に必要なdistと、各公開の記録・画像は残す。

`--dry-run` は事前確認・ビルド・ローカル確認に加え、現在の公開版に対して切り戻し時と同じアセット・画面確認を行う。Cloudflareの配分、バージョン、sourcemap、D1へ書き込まない。書き込みがないので、公開を保留する印を待たない。固定PRプレビューは[別の手順](PR-PREVIEW.md)で確認する。

### 最初の成果物を取り込む

```sh
bun run release --import <版ID> <40桁SHA> <distのフォルダー> <SHA-256照合表>
```

配信中の100%の版IDと、版のmessageに記録されたcommitのSHAを確認する。渡した `dist` の全ファイルを保存時のSHA-256に照合する。照合表には `dist` からの相対パス、または旧配信の `rollout/next/dist/` などで始まるパスを使える。旧配信の照合表に `assets.json` が含まれる場合、そのファイルも照合する。成果物が見つからない場合は配信時のファイルを回収する。再ビルドするとビルドIDとチャンクが変わる。

### 公開を保留する

```sh
bun run release --hold --reason "<理由>" --by "<担当者>"
bun run release --holds
bun run release --unhold <印のID>
```

各担当者が自分の印を外し、すべて外れるまで新しい公開は待つ。印を付ける時点で配分の切り替えが進行中なら、本番確認または切り戻し確認が終わるまで待つ。未完了の記録があれば、先に `--restore` で切り戻しを確認する。印は自動で消えず、3時間を過ぎると古い印として理由と経過時間を表示する。保管場所内の印と出力には担当者と理由が残る。

## 中断と切り戻し

切り替え前に現在100%の版IDを記録する。切り替え後に失敗した時やSIGINT・SIGTERM・SIGHUPを受けた時は、記録した元の版へ戻し、配分、全観測地点と主要画面を確認する。通信が切れて配分を読み書きできない時は、5分間繰り返す。計測の値がない版へも戻せる。配信時点の元の版に戻すため、すでに開いていた新版ページは再読み込みが必要になる場合がある。親が強制終了しても配分の書き込みが終わるまで子プロセスがロックを持つ。応答が途切れたCloudflareの要求がサーバー側で遅れて反映される可能性は残る。

SIGKILLや電源断のあと、配分変更前の記録で元の版が100%と確認できれば、新しい公開はその記録を閉じて進む。配分変更を始めた未完了の記録には次のコマンドを実行する。印が付いていても実行できる。元の版と、この公開が切り替えたbridge・next以外の配分を見つけた場合は、配分を上書きせずに表示する。

```sh
bun run release --restore
```

別の担当者が記録にない版へ切り替えた場合、`--restore` と `--hold` は止まる。復旧担当者は、先に切り替えた担当者と復旧先を確認する。保管場所の未完了の `release.json` にある元の版 (`previous`) か、その公開の `versions.bridge`、`versions.next` のいずれかのIDを選び、手動で100%に戻す。急停止中の場合は、急停止を解除する判断を先に確認する。

```sh
bunx wrangler versions deploy --name luster-testnet "<記録にある版ID>@100%" --yes
bunx wrangler deployments status --name luster-testnet
bun run release --restore
```

| 終了 | 意味                                                                              |
| ---- | --------------------------------------------------------------------------------- |
| 0    | 成功。公開済み、dry runまたは印の操作も含む。                                     |
| 9    | 配分変更を始めずに停止。途中まで登録した版が残ることがある。                      |
| 10   | 元の版への切り戻しと確認が完了した。                                              |
| 11   | 切り戻しの確認または記録が完了しなかった。最後に読み取れた配分を担当者に伝える。  |
| 12   | 公開できる新しいコミットがない。または、渡したSHAが対象と違う。何も書き込まない。 |
| 13   | 印を待つ先行実行に公開を引き継いだ。先行実行が対象を選び直す。                    |

## 見積もりを急いで止める

先に web の見積もりを止め、続けて精算の Worker を止める。web は登録済みの stop に配分を切り替えるだけで止まる。リポジトリの依存をインストールし、`luster-testnet` を配信できるアカウントで Wrangler にログインして行う。

### 止める

1. `bunx wrangler deployments status --name luster-testnet` で、100% の版のタグを読む。タグが `<rollout_id>-next` か `<rollout_id>-bridge` なら、止める版のタグは同じ `rollout_id` の `<rollout_id>-stop`。戻す時のために、今のタグを控える。Bridge に切り戻した後に止めると、止めている間の画面は next と同じになる。
2. 配分を切り替える。末尾に `--dry-run` を足すと、配分を変えずに、選ばれる版を確かめられる。

   ```sh
   rollout_id=<読んだタグから -next か -bridge を除いた部分>
   bunx wrangler versions deploy --name luster-testnet --version-tag "$rollout_id-stop@100%" --yes
   ```

   - `matches multiple versions` で失敗したら、`bunx wrangler versions list --name luster-testnet` で同じタグの版のうち最後に登録した stop の ID を選び、`bunx wrangler versions deploy --name luster-testnet "$stop_id@100%" --yes` を実行する。
   - `No deployable version found` で失敗したら、stop は登録されていない。版を作り直さず、すぐに 4 へ進んで精算の Worker を止める。新しい受け付けはそれだけで止まる。

3. もう一度 `deployments status` で stop が 100% であることを確かめる。公開の実行中に止めた時は、少し待ってから再度読み、stopが100%のままであることを確かめる。次の要求を約5秒おきに送り、3回続けて `503` と `{"state":"unavailable"}` が返れば止まっている。直後は2つの版が混ざって答える。`signed` が返っても、この買い手の鍵は誰も持たないので購入には使えない。`QUOTE_BUYERS` が `*` でない配信では、この要求は止める前から `503` を返し、戻した後も `signed` にならない。その時は、止まったことを配分で確かめ、戻した後は `buyer` を許可した買い手の公開鍵に替えて確かめる。

   ```sh
   curl -sS -w '\n%{http_code}\n' https://testnet.luster.finance/api/gacha/quote \
     -H 'content-type: application/json' \
     --data "{\"buyer\":\"11111111111111111111111111111111\",\"requestId\":\"$(openssl rand -hex 16)\"}"
   ```

4. 出した見積もりの期限を待たずに、[contracts の手順](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md#automatic-stop-and-resume)で精算の Worker も止める。`curl -sS https://testnet.luster.finance/api/gacha/status` が `{"state":"stopped"}` を返すまでは、止まったとみなさない。

2026-12-23 に1つの拠点で1回測った時は、切り替えから8.9秒で web の見積もりが止まった。

### 戻す

1. 精算の Worker を contracts の手順で再開し、`/api/gacha/status` が `{"state":"open"}` を返すことを確かめる。
2. 控えたタグの版に戻す。

   ```sh
   bunx wrangler versions deploy --name luster-testnet --version-tag "<控えたタグ>@100%" --yes
   ```

3. `deployments status` で配分を確かめ、止める時と同じ要求を1回送る。`200` と `"state":"signed"` が返れば戻っている。使わない予約が1件でき、約2分で消える。

### 止めた後に起きること

- 受け付け済みの購入は、精算か返金まで進む。
- 止める前に出した見積もりは最長90秒使える。その間に送られた購入も受け付け済みとして進む。
- Web だけが止まっている間は購入ボタンを押せる。押すと見積もりが断られ、財布は開かない。精算の Worker も止まると「Not open now」になり、押しても何も起きない。
- 止めている間は next にも bridge にも切り替えない。Bridge に切り戻しても止めたことにはならない。どちらにも `QUOTE_BUYERS` があれば、また見積もりが出る。
