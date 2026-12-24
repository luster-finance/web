# テストネットの段階配信

Cloudflare は HTML と静的ファイルのリクエストごとに、その時点で有効な Worker とアセットを選ぶ。旧版と新版が混在する時間に備え、両版の `/_next/static/` を持つ旧コードの **bridge** を先に配信し、同じ静的ファイルを持つ新コードの **next** に切り替える。 [Cloudflare のバージョン混在](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/)

## 成果物を準備する

1. `bunx wrangler deployments status --name luster-testnet` で現在 100% の version ID を確認する。配信担当者がその ID と一緒に保存した `dist/client` と `dist/server` を、アクセス制限された成果物置き場から取得する。既に bridge へ切り戻している場合は、その bridge の `dist` を使う。
2. 取得元の配信記録と保存時のチェックサムを照合する。コミットから再ビルドするとビルド UUID とチャンク名が変わる。公開ページに現れる URL も配布済みファイルの一部に限られる。配信に使った `dist` を特定できない場合は、配信担当者が元の成果物を回収できるまで停止する。
3. 新版の確認済みコミットから一度だけビルドし、同じチェックアウトで成果物を準備する。

```sh
set -e
previous=/path/to/archived/dist
rollout=.local/rollouts/lus-119
bun run deploy:dry
bun run deploy "$previous" "$rollout"
for stage in bridge next; do
  bunx wrangler deploy --config "$rollout/$stage/dist/server/wrangler.json" --dry-run
done
```

準備コマンドは `dist` を複製し、双方の配布物にハッシュ付きチャンク・CSS・Worker スクリプト・音声（`media/*.m4a`）と、ビルド ID で名前空間を分けたマニフェストを入れる。同じ URL に異なるバイト列があれば停止する。知らない種類のファイルが `/_next/static/` にあっても停止する。新しい種類のファイルを足す変更は、必須 CI の `build` が同じコマンドで止める。`scripts/stage-deploy.ts` の `buildAsset` と、下の Playwright の `contentTypes` に種類を足す。Bridge は保存した旧 Worker を新しい入口から呼び出す。両 Worker とも配布物にない `/_next/static/` を空の `404 no-store` で返す。`assets.json` に両入力のパスと SHA-256 を記録し、next にそのビルドの非公開 sourcemap を同梱する。元の `dist` やリモートには書き込まない。

両ステージをそれぞれ `bunx wrangler dev --local --config "$rollout/<stage>/dist/server/wrangler.json" --port <port>` で起動する。URL を渡すと Playwright が、両ステージの欠落 JS・map と和集合の全アセットの MIME・内容を照合する。

```sh
ROLLOUT_DIR="$rollout" BRIDGE_URL=http://localhost:5221 NEXT_URL=http://localhost:5222 \
  BASE_URL=http://localhost:5222 bunx playwright test deployment-stages.spec.ts --project=desktop-chromium
```

## Home がアップロードして切り替える

公開Proofを追加する配信は、専用R2バケット`luster-ecvrf-proofs`、Web、精算Workerの順に行う。バケット作成の指示を受けて専用バケットを用意し、Webの配信準備を始める前に`bunx wrangler r2 bucket info luster-ecvrf-proofs`が成功することを確かめる。存在しない時は終了コード1 (R2 APIのエラー10006) になり、配信を止める。Wranglerの自動作成を無効にするため、版のアップロードには`--no-experimental-provision`を指定する。[Cloudflareのリソース自動作成](https://developers.cloudflare.com/changelog/post/2025-10-24-automatic-resource-provisioning/)

最初にインデックスの D1 を準備する。`bun run db:prepare --remote` はマイグレーションの適用、足りない列の追加、Worker が使う全テーブルと列の確認を行い、どれかが失敗すると終了コード 1 を返す。その場合は配信に進まない。準備は既存の行を変えないので、bridge の旧 Worker もそのまま動く。

次に、配信する版が読む vars、secret、binding の名前がそろうことを確かめる。`bun scripts/check-worker-names.ts "$rollout/next/dist/server/wrangler.json"` は、設定ファイルの名前と、公開中の Worker の secret の名前だけを読み、足りない名前があれば終了コード 1 を返す。その場合は配信に進まない。

同じ配信中は同一の成果物と version ID を使う。`rollout_id` は配信記録と共通の一意な名前にする。次のアップロードは Worker バージョンを作成し、トラフィックの配分は後のコマンドで変更する。

```sh
bun run maps:upload --remote "$rollout/next"
bunx wrangler versions upload --no-experimental-provision --config "$rollout/bridge/dist/server/wrangler.json" --tag "$rollout_id-bridge"
bunx wrangler versions upload --no-experimental-provision --config "$rollout/next/dist/server/wrangler.json" --tag "$rollout_id-next"
```

続けて、[見積もりを急いで止める](#見積もりを急いで止める)ための **stop** を登録する。stop は next の複製から `QUOTE_BUYERS` だけを外した版で、画面と索引は next と同じに動き、見積もりだけを断る。前の配信の stop に切り替えると画面も前の版に戻るため、配信のたびに作り直す。

```sh
cp -R "$rollout/next" "$rollout/stop"
jq 'del(.vars.QUOTE_BUYERS)' "$rollout/next/dist/server/wrangler.json" > "$rollout/stop/dist/server/wrangler.json"
bunx wrangler versions upload --no-experimental-provision --config "$rollout/stop/dist/server/wrangler.json" --tag "$rollout_id-stop"
```

- next のすぐ後に登録する。secret は最後に登録した版から引き継がれる。
- `--keep-vars` は付けない。付けると、外した `QUOTE_BUYERS` が残る。
- `bunx wrangler versions view "$stop_id" --name luster-testnet` の Vars に `QUOTE_BUYERS` がなく、ほかの設定と secret の名前が next と同じことを確かめる。
- `bunx wrangler versions deploy --name luster-testnet --version-tag "$rollout_id-stop@100%" --yes --dry-run` で、stop をタグから選べることを確かめる。配分は変わらない。
- 登録し直す時は、毎回新しい `rollout_id` で bridge、next、stop の3つをそろえる。同じタグの版が2つあると、`--version-tag` は失敗する。
- `wrangler versions secret put` は、最後に登録した版、ふつうは stop をもとに新しい版を作る。その版は配信せず、続けて新しい `rollout_id` で3つを登録し直す。変えた secret は、登録し直した版に引き継がれる。

1. 3つの version ID を記録する。直前の version ID がまだ 100% であることを照合し、`bunx wrangler versions deploy --name luster-testnet "$bridge_id@100%"` を実行する。この段階では HTML は旧版のままなので、切替伝播中も既存のページが使うアセットを両方の Worker が持つ。
2. Bridge の 100% 配信を確認し、切替がエッジに伝播する時間を置く。`assets.json` で選んだ旧版専用・新版専用の JS や CSS を公開ホストの複数の観測地点から取得し、200、正しい Content-Type、記録した SHA-256 を確認する。新版専用 URL がどこかで取れない間は次へ進まない。
3. `bunx wrangler versions deploy --name luster-testnet "$next_id@100%"` を実行し、公開ホストで旧版・新版両方のアセットと画面を再確認する。現在の version ID、コミット、実際にアップロードした `dist` のチェックサムと成果物を保存する。

公開Proofの対象になっている既存11件すべてをWebの`/ecvrf-proofs/`経路から取得できることを公開ホストで確かめてから、精算Workerの`CLOSE_TICKETS`を有効にする。

この手順は既存 Worker のバージョン配分を操作する。ルート、DNS、Cron とストレージの構成変更は別途扱う。

## 再開と切り戻し

- 中断後は `wrangler deployments status` と `wrangler versions list` で配分・version ID・タグを照合する。すでに作ったバージョンはその ID で再利用する。マップ登録は保存した next で再実行できる。ローカル準備の中断で残った `.tmp-*` は配信に使わず、同じ入力で準備し直す。
- Next に切り替えた後の切り戻し先は、この配信の `bridge_id`。`bunx wrangler versions deploy --name luster-testnet "$bridge_id@100%"` を実行する。すでに開いている新版ページの遅延読み込みも bridge が返す。
- 次回も実際に配信中の `dist` を入力にする。以前の配信から引き継いだアセットも残る。古いアセットの整理を行う場合は、対象ページの保持期間と切り戻し先を確認して別の配信にする。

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

3. もう一度 `deployments status` で stop が 100% であることを確かめる。次の要求を約5秒おきに送り、3回続けて `503` と `{"state":"unavailable"}` が返れば止まっている。直後は2つの版が混ざって答える。`signed` が返っても、この買い手の鍵は誰も持たないので購入には使えない。`QUOTE_BUYERS` が `*` でない配信では、この要求は止める前から `503` を返し、戻した後も `signed` にならない。その時は、止まったことを配分で確かめ、戻した後は `buyer` を許可した買い手の公開鍵に替えて確かめる。

   ```sh
   request_id_bytes=8  # timed-only にする前の版では 16
   curl -sS -w '\n%{http_code}\n' https://testnet.luster.finance/api/gacha/quote \
     -H 'content-type: application/json' \
     --data "{\"buyer\":\"11111111111111111111111111111111\",\"requestId\":\"$(openssl rand -hex "$request_id_bytes")\"}"
   ```

4. 出した見積もりの期限を待たずに、[contracts の手順](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md#automatic-stop-and-resume)で精算の Worker も止める。`curl -sS https://testnet.luster.finance/api/gacha/status` が `{"state":"stopped"}` を返すまでは、止まったとみなさない。
   有効な許可リストがある版では、ヘッダーなしの要求は精算の状態によらず`stopped`を返す。
   試験者の公開アドレスを指定して精算の状態を確かめる。

   ```sh
   buyer='<許可リストに入っている試験者の公開アドレス>'
   curl -sS -H "x-draw-buyer: $buyer" https://testnet.luster.finance/api/gacha/status
   ```

2026-12-23 に1つの拠点で1回測った時は、切り替えから8.9秒で web の見積もりが止まった。

### 戻す

1. 精算の Worker を contracts の手順で再開し、`/api/gacha/status` が `{"state":"open"}` を返すことを確かめる。
   有効な許可リストがある版では、止める手順4と同じ`curl -sS -H "x-draw-buyer: $buyer" https://testnet.luster.finance/api/gacha/status`を使う。
2. 控えたタグの版に戻す。

   ```sh
   bunx wrangler versions deploy --name luster-testnet --version-tag "<控えたタグ>@100%" --yes
   ```

3. `deployments status`で配分を確かめる。許可リストの版へ戻した場合は、試験者の公開アドレスで
   `curl -sS -H "x-draw-buyer: $buyer" https://testnet.luster.finance/api/gacha/status`を送り、`open`を確かめる。
   次に見積もりの要求を1回送る。`timed-only`の版へ戻した時は`openssl rand -hex 8`、
   それより前の版へ戻した時は`openssl rand -hex 16`を使う。`200`と`"state":"signed"`が返れば戻っている。
   使わない予約が1件でき、約2分で消える。

   ```sh
   buyer='11111111111111111111111111111111' # 許可リストの版では試験者の公開アドレス
   request_id_bytes=8  # timed-only にする前の版へ戻した時は 16
   curl -sS -w '\n%{http_code}\n' https://testnet.luster.finance/api/gacha/quote \
     -H 'content-type: application/json' \
     --data "{\"buyer\":\"$buyer\",\"requestId\":\"$(openssl rand -hex "$request_id_bytes")\"}"
   ```

試験者だけに発行している間は`DRAW_RENT_RETURN`を設定しない。一般再開で`DRAW_RENT_RETURN=1`にした後は、
緊急停止中もその設定を保ち、費用、返金、Proofに保管料の説明を出す。

### 止めた後に起きること

- 受け付け済みの購入は、精算か返金まで進む。
- 止める前に出した見積もりは最長90秒使える。その間に送られた購入も受け付け済みとして進む。
- Web だけが止まっている間は購入ボタンを押せる。押すと見積もりが断られ、財布は開かない。精算の Worker も止まると「Not open now」になり、押しても何も起きない。
- 止めている間は next にも bridge にも切り替えない。Bridge に切り戻しても止めたことにはならない。どちらにも `QUOTE_BUYERS` があれば、また見積もりが出る。
