# Web の実行環境

## ブラウザと Worker

PR レビュー用のビルドは [専用 Wrangler 設定](../wrangler.pr-preview.jsonc)から別 Worker にアップロードする。[公開手順と権限](PR-PREVIEW.md)を参照。

[Vite 設定](../vite.config.ts) で vinext と Cloudflare Vite プラグインを起動する。開発時は workerd でページと API を実行する。本番ビルドは `dist/client` に公開アセットを、`dist/server` に Worker と配布用 Wrangler 設定を出力する。`bun run start` はビルド済み Worker のローカルプレビューを開く。

Wallet Standard の検出、Solana RPC、署名要求、localStorage はブラウザで実行する。`#wallet-controls` の workerd 用エントリーはサーバーレンダリング時のウォレット SDK 読み込みを防ぐ。

## 設定とデータ

[wrangler.jsonc](../wrangler.jsonc) が Worker 名、カスタムドメイン、互換日、公開アセット、環境変数の正本。API は Worker 上の `cloudflare:workers` から環境を受け取る。`COINGECKO_API_KEY` と `QUOTE_SIGNING_KEY` は Workers secrets に設定し、リポジトリには保存しない。ローカル設定は [.env.example](../.env.example) に従う。

在庫のインデックスは `INDEX_DB`（D1）に保存する。`worker/entry.ts` が毎分の cron と `/api/*` を受け、ページと有料券 API は vinext に渡す。`INVENTORY_RPC_URLS` は Worker 側に設定し、ローカルでは Wrangler の D1 を使う。

## ライブデータとマーケット

`INDEXER_URL`（contracts の `indexer/` の非公開オリジン）を設定すると、`/api/*` は同じ応答形式のままインデクサーから答え、`/api/live/stream` がインデクサーの SSE をそのままブラウザへ中継する。未設定なら D1 の経路だけが動き、cron も従来どおり D1 を更新する（設定時は cron の D1 更新を止める）。インデクサーの前段に認証プロキシがある場合は `INDEXER_TOKEN` を Workers secret に入れる。インデクサーのオリジンとトークンはブラウザに出さない。

取引は `MARKETPLACE_ENABLED=true`、`MARKETPLACE_PROGRAM_ID`（そのクラスタのマーケットプログラム）、`INDEXER_URL` の 3 つがそろったときだけ有効になる。本番の `wrangler.jsonc` は `MARKETPLACE_ENABLED=false` で、LUS-52 のデプロイ後に切り替える。

| クラスタ | マーケットプログラム                                                |
| -------- | ------------------------------------------------------------------- |
| localnet | `3cRDTSe3vLkKkGvfG9Rid8cTsPh5kFT6JzAaYCGgH6m4`（IDL の genesis ID） |
| Devnet   | 未デプロイ（LUS-52 で決まる ID を `MARKETPLACE_PROGRAM_ID` に設定） |

`INDEXER_MACHINE_ID` に weighted machine の PDA を指定すると、その機械の公表確率、残数、宣言額を表示する。未指定時は Demo Collection のプールを読む。weighted machine 用のチケット発行は未実装のため、表示中は新しい抽選を開始できない。マーケットの取引対象は Demo Collection コレクション。

ブラウザの RPC は Solana Devnet。ビルド時の `VITE_SOLANA_RPC` はローカル validator 向けの上書きで、本番ビルドでは設定しない。ローカル実行では `CLOUDFLARE_INCLUDE_PROCESS_ENV=true` を付けるとシェルの環境変数が Worker に渡る。マーケットの IDL と型は contracts の `client/idl/marketplace.json`・`client/types/marketplace.ts` を `src/contracts/idl/` にコピーしたもの。

無料・有料の抽選は同じプールと受領記録を使う。有料券は署名付き見積りを添えて支払いと抽選要求を同時に記録し、ORAO の応答後にコインを受け取る。ブラウザには署名の確認と再試行に使う情報を保存する。プログラム IDL の TypeScript 宣言は次のコマンドで再生成できる。

```sh
anchor idl type src/contracts/idl/payments.json -o src/contracts/idl/payments.d.ts
anchor idl type src/contracts/idl/inventory_draw.json -o src/contracts/idl/inventory_draw.d.ts
```

## 検証

`bun run check` は整形、型を使う lint、TypeScript、単体テストを実行する。CI は凍結した Bun lockfile でインストールし、同じ検査、Wrangler の dry-run、ビルド済みアプリに対する Chromium テストを実行する。Chromium テストは 2 ページの表示、廃止 URL の 301 転送、読み込み中のレイアウトシフト（低速回線と CPU 4 倍減速で 0.01 以下）、ビルド済み CSS で select がピル型と独自の矢印になること（`e2e/controls.spec.ts`）を確認する。単体テストの `tests/style.test.ts` は `src/style.css` の select・text 系 input の角丸と `appearance` を検査する。Devnet に実取引を送るテスト（`inventory-draw.devnet`・`pay.devnet`）は明示依頼があるときだけ実行する。マーケットとライブフィードの Chromium テスト（`market.localnet`）はローカル validator と実インデクサーに対して実行し、Devnet には接続しない。CI では実行しない。起動方法は [README](../README.md#live-data-and-marketplace-lus-44-lus-49) にある。

### 2つのコミットの比較

[Compare](../.github/workflows/compare.yml) は、基準と候補のコミットを同じ runner でビルドし、同じ試験を交互に動かして、試験ごとの成功数と失敗数を job summary に出す。Actions の Compare から **Run workflow** で起動する。

- SHA は、このリポジトリのブランチに含まれる小文字40桁だけを受け付ける。fork や削除済みブランチだけにあるコミットは、ビルドの前に拒否する。
- spec、Playwright の設定、試験用の依存は、基準の計測でも候補のコミットのものを使う。spec が `src/` から読む期待値も候補のものになる。`client-errors.spec.ts` は `src/i18n/switcher.tsx` の行番号を照合するので、このファイルが違うコミット同士の比較には使わない。
- `build` は、公開ビルドの `public` か、`/design-review` を使う spec 向けの `design-review` を選ぶ。`design-review` は両方のコミットに `scripts/design-review/wrangler.pack.jsonc` が要る。`pr-preview` のビルド、localnet、Devnet の実取引には対応しない。
- 試験の失敗は結果として表に出し、job は成功のままにする。入力、ビルド、起動、撮影の失敗と、動いた試験が0件の場合は job を失敗にする。
- 撮影したページの応答が200番台以外のときは、側、パス、HTTP ステータスを summary に出し、job は失敗にしない。存在しないパスは「Page not found」が 200 で返るため、この一覧には出ない。画像で確かめる。
- 画像は1日で消える。保存に失敗しても summary の件数は残る。Linux の WebKit はフォントと描画が macOS と違うため、見た目の合否には使わない。

### 表示言語と参考為替レート

Market と Profile は Worker で最初の HTML の言語と通貨を決める。言語は共有 URL の `?lang=`、明示選択の cookie、Accept-Language、英語の順。通貨を選ぶまでは、表示言語が日本語なら JPY、それ以外なら USD を使う。通貨を手動で選んだときだけ cookie に保存し、その後は言語を変えても選んだ通貨を使う。

表示用の為替は [Frankfurter の ECB データ](https://frankfurter.dev/) から鍵なしで取得する。4 レートの基準通貨 EUR、観測日、正の有限値を検証し、同じ日の値だけを使う。Worker は1時間で再取得し、取得に失敗した場合も観測日から7日未満の値だけを使う。有効な値がない場合は元の円額を表示する。CNY の記号は全言語で CN¥ とする。`/pay` のチケット原価、CoinGecko のトークン価格と流動性チェック、署名・送信額は従来の円建て決済経路で決まる。

### PR #11 の売買デモ

専用プレビューだけに Worker 変数 `TRADE_DEMO=true` を設定すると、Market から `/trade-demo` を開ける。未設定時は入口が表示されず、直接アクセスは 404。商品は Demo Collection カタログの #79、最初の2件は固定サンプルの 0.20、0.25 デモ SOL。以降の価格・所有者・履歴は同じタブで確定したデモ売買から計算する。保管先はそのタブの sessionStorage で、ウォレット、RPC、D1、実際の Profile に書き込まない。「デモをリセット」で初期状態に戻る。

## Deployment compatibility

IDL と quote・ORAO・抽選のハッシュ形式は [contracts の固定コミット](https://github.com/luster-finance/contracts/tree/69930da842f3f3f72b8e88257216ec1bf07df26f/client) に対応する。固定プールのアドレスを導く seed と program ID は継続するが、既存 Devnet プールの確定済み root は書き換えられない。対応するバイナリとデータを同じ環境に用意するまでは現行 Devnet に接続しない。新環境のプログラム ID や PDA が変わる場合は、IDL・クライアント・設定と metadata の root を一緒に再検証する。

Worker とブラウザは pool の root と公開 JSON 100件から得た root を照合する。一致しない場合、インデックスはスナップショットを確定できず、ウォレットは抽選に署名できない。D1 は新しいテーブルにチェーンから再構築する。既存の D1 とブラウザ保存データには削除処理を行わない。保存済み抽選の再開には同じプール・契約の組み合わせが必要。

[各資産の対応表](inventory-metadata.csv) に Devnet の記録と新しい公開先の SHA-256 を記載する。ビルド時に同梱の固定アーカイブを展開し、既発行 NFT の URI から元の JSON、コレクション、参照画像を同じホストで返す。配信時の外部取得はない。

Web 専用 GA4 の公開変数 `GA4_MEASUREMENT_ID` と `GA4_FRAME_ORIGIN` は本番ホストのみで使う。[有効化条件と検証手順](analytics.md)。

物理コインのメタデータと画像は既存の `ASSETS` binding で配信する。正規オリジンとクラスタは環境ごとに固定する。[公開手順と環境変数](coin-metadata.md)を参照。

## ブラウザ例外の調査

vinext は hydration 前に `src/instrumentation-client.ts` を読み込む。ブラウザ例外と未処理の Promise rejection は Sentry SDK が、React のルート境界は `src/app/global-error.tsx` が捕捉する。送信先は同じ Worker の `POST /api/client-errors`。Workers Logs で `message = client-error` を検索し、Envelope の `event_id` で絞る。元のファイル・行・列は `frames[].original`（行・列ともに 1 始まり）。対応する map がないフレームには、サニタイズ済みの生成位置が残る。

例外は型・捕捉経路・位置で識別する。任意のメッセージ、DOM の文字列、フォーム値、ウォレット、HTTP ヘッダー・本文は収集しない。操作履歴はクリック、ページ遷移、同一オリジンの fetch・XHR の直近 30 件。既知のパスだけを残し、収集リクエストは除く。Worker は同じ許可リストを再適用し、1 回の POST を 32 KiB・1 イベント・16 フレームに制限する。R2 の参照は最大 4 オブジェクト、各 2 MiB まで。

### ビルドと保持期間

Vite の client ビルドごとに UUID を生成する。SDK と `.wrangler/client-errors/build.json` が同じ UUID を持つ。ビルドプラグインは各 JS の hidden map からソース本文を省き、公開出力に書く前に map を `.wrangler/client-errors/<release>/` に取り出す。Cloudflare の assetsignore でも map を除外する。

`wrangler.jsonc` の `CLIENT_ERROR_MAPS` は非公開の R2 に接続する。キーは `client-errors/<release>/_next/static/chunks/<hash>.js.map`。保持期間はアップロードから **30 日**。専用バケットの管理者がカスタムドメインと r2.dev 公開を無効にし、初回に次のルールを追加する。ルールは R2 のバケット設定に保存される。[Cloudflare のライフサイクル仕様](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

```sh
bunx wrangler r2 bucket lifecycle add luster-client-sourcemaps expire-client-errors client-errors/ --expire-days 30
bunx wrangler r2 bucket lifecycle list luster-client-sourcemaps
```

本番の `bun run deploy` はビルド、全 map の登録、Worker の配信を順に行う。固定プレビューや手動のバージョン配信でも、同一ビルドで `bun run maps:upload --remote` が成功してから既存のプレビュー用設定で `wrangler versions upload` を実行する。途中でビルドし直すと release が変わる。失敗時は同じ成果物で登録を再実行できる。`bun run deploy:dry` はリモートに書き込まない。

### 確認

`BASE_URL=<固定プレビューURL> bunx playwright test client-errors.spec.ts --project=desktop-chromium` は新規 Chromium で合成例外を発生させ、Envelope の送信先・応答・イベント ID・操作順序を確認する。同じコマンドに `OLD_CLIENT_URL=<以前の固定プレビューURL>` を付けると、以前の HTML と JS を現在のオリジンで読み込み、現在の Worker に送る。Cloudflare の Version URL は Workers Logs の対象外。固定 URL でブラウザ送信を確認した後、同じ version ID を配信する専用プレビュー Worker の通常 URL でも実行する。そちらの React 境界の TypeError の ID を Workers Logs で引き、`src/i18n/switcher.tsx` の focus 呼び出しの位置を照合する。生成フレームの URL に `.map` を付けて直接 GET し、404 を確認する。[Cloudflare の Version URL の制限](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/#limitations)

マージ後は配信担当者が、本番に配信したバージョンと release を記録し、Market と Profile の本文・コンソール・ネットワークを確認する。本番で自然発生した最初のイベントの ID・復元位置・操作順序を Logs と照合する。合成例外による検証は固定プレビューで実行できる。
