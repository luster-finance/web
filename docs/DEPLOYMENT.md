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

準備コマンドは `dist` を複製し、双方の配布物にハッシュ付きチャンク・CSS・Worker スクリプトと、ビルド ID で名前空間を分けたマニフェストを入れる。同じ URL に異なるバイト列があれば停止する。Bridge は保存した旧 Worker を新しい入口から呼び出す。両 Worker とも配布物にない `/_next/static/` を空の `404 no-store` で返す。`assets.json` に両入力のパスと SHA-256 を記録し、next にそのビルドの非公開 sourcemap を同梱する。元の `dist` やリモートには書き込まない。

両ステージをそれぞれ `bunx wrangler dev --local --config "$rollout/<stage>/dist/server/wrangler.json" --port <port>` で起動する。URL を渡すと Playwright が、両ステージの欠落 JS・map と和集合の全アセットの MIME・内容を照合する。

```sh
ROLLOUT_DIR="$rollout" BRIDGE_URL=http://localhost:5221 NEXT_URL=http://localhost:5222 \
  BASE_URL=http://localhost:5222 bunx playwright test deployment-stages.spec.ts --project=desktop-chromium
```

## Home がアップロードして切り替える

最初にインデックスの D1 を準備する。`bun run db:prepare --remote` はマイグレーションの適用、足りない列の追加、Worker が使う全テーブルと列の確認を行い、どれかが失敗すると終了コード 1 を返す。その場合は配信に進まない。準備は既存の行を変えないので、bridge の旧 Worker もそのまま動く。

次に、配信する版が読む vars、secret、binding の名前がそろうことを確かめる。`bun scripts/check-worker-names.ts "$rollout/next/dist/server/wrangler.json"` は、設定ファイルの名前と、公開中の Worker の secret の名前だけを読み、足りない名前があれば終了コード 1 を返す。その場合は配信に進まない。

同じ配信中は同一の成果物と version ID を使う。`rollout_id` は配信記録と共通の一意な名前にする。次のアップロードは Worker バージョンを作成し、トラフィックの配分は後のコマンドで変更する。

```sh
bun run maps:upload --remote "$rollout/next"
bunx wrangler versions upload --config "$rollout/bridge/dist/server/wrangler.json" --tag "$rollout_id-bridge"
bunx wrangler versions upload --config "$rollout/next/dist/server/wrangler.json" --tag "$rollout_id-next"
```

1. 両方の version ID を記録する。直前の version ID がまだ 100% であることを照合し、`bunx wrangler versions deploy --name luster-testnet "$bridge_id@100%"` を実行する。この段階では HTML は旧版のままなので、切替伝播中も既存のページが使うアセットを両方の Worker が持つ。
2. Bridge の 100% 配信を確認し、切替がエッジに伝播する時間を置く。`assets.json` で選んだ旧版専用・新版専用の JS や CSS を公開ホストの複数の観測地点から取得し、200、正しい Content-Type、記録した SHA-256 を確認する。新版専用 URL がどこかで取れない間は次へ進まない。
3. `bunx wrangler versions deploy --name luster-testnet "$next_id@100%"` を実行し、公開ホストで旧版・新版両方のアセットと画面を再確認する。現在の version ID、コミット、実際にアップロードした `dist` のチェックサムと成果物を保存する。

この手順は既存 Worker のバージョン配分を操作する。ルート、DNS、Cron とストレージの構成変更は別途扱う。

## 再開と切り戻し

- 中断後は `wrangler deployments status` と `wrangler versions list` で配分・version ID・タグを照合する。すでに作ったバージョンはその ID で再利用する。マップ登録は保存した next で再実行できる。ローカル準備の中断で残った `.tmp-*` は配信に使わず、同じ入力で準備し直す。
- Next に切り替えた後の切り戻し先は、この配信の `bridge_id`。`bunx wrangler versions deploy --name luster-testnet "$bridge_id@100%"` を実行する。すでに開いている新版ページの遅延読み込みも bridge が返す。
- 次回も実際に配信中の `dist` を入力にする。以前の配信から引き継いだアセットも残る。古いアセットの整理を行う場合は、対象ページの保持期間と切り戻し先を確認して別の配信にする。
