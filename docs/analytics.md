# Web の利用計測

対象は `testnet.luster.finance` の Web 専用 GA4 ストリーム。オーナーの判断（2026-12-11）「analyticsのやつも普通にgoogle analyticsをつけるだけだからopt inとか不要」に従い、同意の手順は置かない。測定 ID が設定された本番ホストでは、全ページの表示ごとに計測フレームを読み込み、最初の画面から計測する。Analytics の On/Off の UI、cookie `luster_analytics`、localStorage の撤回記録は廃止した。以前の版が保存した値は読まない。

自動操作のブラウザー（`navigator.webdriver` が `true`）では計測フレームを開かない。送信を確かめる試験では、ページを開く前にこの印を `false` に変える（E2E は `e2e/analytics-capture.ts` の `capture` が変える）。

## イベント

| イベント           | 単位と発火条件                                                                                                                                                                    | 送るパラメータ                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| page_view          | Market、Profile、利用可能な取引デモの初回表示と別画面への遷移。明示リロードは新しい閲覧                                                                                           | screen_name = market / profile / trade_demo              |
| coin_detail_open   | Market または Profile のコイン詳細シートを開いたとき。シリアル切替、ログイン復帰、データ更新は除外                                                                                | なし                                                     |
| login_start        | 未ログインの利用者が Privy ログインまたは直接ウォレット接続を開始                                                                                                                 | なし                                                     |
| login              | その開始に対応する Privy の認証成功または直接接続の成功。セッション復元、既ログインの通知、署名、決済用ウォレット接続は除外。再読み込みを伴うログインは、次のページ表示の後に送る | なし                                                     |
| operation_start    | 新しい抽選 intent の作成、または実取引・デモの確認シートが開いたとき                                                                                                              | operation、transaction_mode                              |
| operation_complete | 次表の成立を一度だけ記録                                                                                                                                                          | operation、transaction_mode                              |
| operation_cancel   | 出品取消またはオファー取消のチェーン確定                                                                                                                                          | operation = delist / cancel、transaction_mode = on_chain |

| operation                | main の確認条件                                                                                                 | 稼働リリース枝の UI                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| draw                     | Edition 抽選レシート、受領者の所有、乱数再計算の一致                                                            | 抽選あり                                 |
| paid_draw                | 有料レシートの request ID、受領者、コレクション、保有者の一致                                                   | 有料抽選あり。稼働版の既存受領確認を使用 |
| list / buy               | デモの出品・購入は sessionStorage への保存成功。署名取引は送信した取引の confirmed / finalized と成功ステータス | デモのみ                                 |
| reprice / offer / accept | 出品の価格変更、オファーの作成・受諾の署名取引が確定                                                            | 該当 UI なし                             |
| delist / cancel          | 出品取消・オファー取消が確定。operation_cancel のみ                                                             | 該当 UI なし                             |

`transaction_mode=on_chain` はテスト用チェーンでの操作。`demo` は取引デモの出品・購入のみ。デモの参加者切替、初期データ、リセットに成立はない。コインに表示される参考価格や記録済みの抽選アニメーションも計測対象外。即売の売り手側、対向ウォレットの同期、シートを閉じる、署名拒否・失敗の件数から売却・取消の成立を推定しない。支払画面、抽選結果、オッズ、証明、履歴などのシートは独立した page_view に数えない。404 と API も除外する。

既定のログインはメール、Google、ウォレット。Google は別ページへ移動して戻るため、同じ開始を確認できない。login_start だけを計上し、login は計上しない。再読み込みの後に login を送るのは、Devnet に切り替えた Phantom のログインだけ。

抽選の request ID と送信済み取引の署名は、操作名とともにブラウザ内で SHA-256 に変換し、計測フレームを開いたページで作成された未確認取引だけを照合する。既存のローカル intent / 署名確認が成功したときに Web Locks で一度だけ消費する。24時間以内・最大100件。保存やロックが使えない場合、期限超過、以前の版の取引、確認前のタブ終了による欠測は許容する。ウォレット、署名、注文 ID、ハッシュ、商品名、金額、メール、自由記述は送らない。開始・成立とも再表示や非同期通知から生成しない。

## 稼働前の設定と照合

1. PM は Web 専用ストリームの「拡張計測」を全て無効にする。履歴の変更による自動画面表示、スクロール、外部クリック、フォームの計測も確認する。Google シグナル、広告のパーソナライズ、自動ユーザー提供データ収集、追加のタグ配信先・広告連携を無効にする。
2. 「管理 → カスタム定義」でイベントスコープのディメンション `operation`、`transaction_mode`、`screen_name` を同名のイベントパラメータに登録する。PM は測定 ID を Tech Lead に渡す。Tech Lead は承認したリリースの本番 Worker だけに公開変数 `GA4_MEASUREMENT_ID` と `GA4_FRAME_ORIGIN` を設定する。両方とも空欄が既定。隔離先にはアプリと cookie サイトが異なる、承認済みの専用 HTTPS オリジンが必要。専用オリジンは `https://luster-ga4-frame.yamadaasuma.workers.dev` の完全一致を要求する。そこで同版の /analytics/frame とその静的スクリプトを配信し、アプリの認証 cookie、リダイレクト、追加スクリプトがないことを確認する。専用オリジンの承認・配信までは両変数を空欄のままにする。発行先ホスト、ID 形式、隔離先がすべて揃ってから、タグを独立した sandbox フレームに読み込む。
3. フレームは元ページの DOM、cookie、referrer を読めない。送信先は Google タグと GA 収集の指定ホストに限定し、設定とイベントに固定のページ URL・タイトル・referrer を渡す。自動 page_view と Google 広告機能を無効化し、analytics_storage を granted、広告関連の3項目を denied とする。Google タグの cookie は隔離先ホスト専用・セッション期限・Secure・SameSite=None・Partitioned。ブラウザ制限で保存や計測ができない場合は欠測となる。元ページの cookie や識別子を代用しない。
4. 固定 preview の SHA は Cloudflare の version tag と Git で照合する。通常アクセスではタグ取得と収集は0件。Playwright がブラウザ内でのみ空の ID と隔離先を合成 ID とテスト専用オリジンに差し替え、同じ固定版のフレーム応答をブラウザ内で供給する。タグ・収集先をインターセプトし、実データを GA に送らずに同じ UI を操作する。通常の CI はテスト用タグを使う。実タグは合成 ID 向けの gtag.js をローカルに保存し、下記の GA4_TAG_FILE を指定する。本番候補の確認では、対象ストリーム向けに配信された未変更のタグをローカルに保存し、同じ ID を GA4_OFFLINE_TAG_ID に指定して Chromium・モバイル WebKit で再検証する。ID は Playwright が取得済みの HTML にだけ設定し、公開版の設定や CI に入れない。タグ要求はローカルファイルで応答し、収集要求もブラウザ内で止める。
5. 本番配信後、Tech Lead は固定ページ名、初回表示、リロードと中断、成立1件をネットワークと GA4 の Realtime で照合する。DebugView を使う場合は管理下のテスト端末でデバッグモードを有効にし、パラメータを確認する。収集要求では analytics_storage 許可・ad_storage 拒否（現行の実タグでは gcs=G101）を照合する。通常の本番イベントに debug_mode を一律追加しない。集計への反映には24～48時間かかる場合がある。
6. 「探索 → 自由形式」で行を operation、列を transaction_mode、指標を Event count にする。フィルタを event name = operation_complete とし、成立を集計する。取消は operation_cancel、開始は operation_start の別表で確認する。Events レポートと同じ期間・ストリームで合計を照合する。設定前の期間はカスタムディメンションで遡及集計できない。

```sh
bun run check
bun run deploy:dry
BASE_URL=<固定previewのorigin> DEMO_PREVIEW_URL=<同じorigin> \
  GA4_TAG_FILE=<ローカルに保存した合成ID用gtag.js> \
  bun run playwright test analytics.spec.ts --project=desktop-chromium
```

Google 公式資料：[手動 pageview](https://developers.google.com/analytics/devguides/collection/ga4/views)、[タグ設定](https://developers.google.com/analytics/devguides/collection/ga4/reference/config)、[拡張計測](https://support.google.com/analytics/answer/9216061)、[同意](https://developers.google.com/tag-platform/security/concepts/consent-mode)。

実ストリームのタグは `js` の処理中に宛先を初期化することがある。専用フレーム内で `js` より先に `gtag("set", …)` を呼び、手動画面表示、固定ページ情報、広告拒否、フレームのホスト限定セッション Cookie（SameSite=None・Secure・Partitioned）を設定する。後続の `config` だけに指定すると、クロスサイトで Cookie が作成されず収集が止まる場合がある。PM はストリームの拡張計測に加え、Google タグの自動イベント検出、ユーザー提供データの自動収集、リンクされた宛先も配信前に確認する。

Google タグはサンプリングされた診断用通信（www.googletagmanager.com の /a と /td）を試行することがある。隔離フレームの CSP は診断通信を拒否するため、ブラウザのコンソールに拒否が出ることがある。固定版の試験はその宛先・画面情報を検査し、GA の収集先に対する CSP 拒否は失敗として扱う。

## 現行リリースの切替と復帰

Tech Lead はリリース用 PR が取り込まれたコミットを使う。LUS-74 の配信後、`wrangler deployments status --name luster-testnet --json` で配信中の version ID と比率を控える。`wrangler versions view` でその版の tag、公開変数、secret の名前、D1、静的資産と互換設定を比較用に保存する。secret の値は不要。

`bun run deploy:dry` が生成した `dist/server/wrangler.json` を使う。`name=luster-testnet`、既存 INDEX_DB・ASSETS・抽選 program ID・料金設定が配信中の版と一致し、LUS-74 の bindings も含むことを照合する。承認済み隔離先と測定 ID は配信端末だけに設定する。以下は Tech Lead 用の手順。LUS-74 の手順どおり、同じビルドの非公開 source maps を配信担当が登録してから version をアップロードする。途中で再ビルドしない。最初は upload に `--dry-run` を付け、公開変数を含むログをテスト成果物に転記しない。

```sh
bunx wrangler versions upload -c dist/server/wrangler.json --name luster-testnet \
  --keep-vars --tag "$(git rev-parse HEAD)" \
  --var "GA4_MEASUREMENT_ID:$GA4_MEASUREMENT_ID" --var "GA4_FRAME_ORIGIN:$GA4_FRAME_ORIGIN"
bunx wrangler versions view "$candidate_version" --name luster-testnet --json
bunx wrangler versions deploy "$candidate_version@100" --name luster-testnet
bunx wrangler deployments status --name luster-testnet --json
```

アップロードした版の tag・bindings・互換設定を照合してから比率を切り替える。障害時は `wrangler versions deploy "$previous_version@100" --name luster-testnet` で直前の LUS-74 版に戻し、status で比率を確認する。復帰に D1 の巻き戻しや secret の再登録は不要。

## 計測フレームの配布物

`bun run build:analytics-frame` は既定で本番親オリジンだけを許可する独立した Worker を生成する。`bunx wrangler deploy -c analytics-frame/wrangler.jsonc --dry-run` で binding が0件であることを確認する。GET/HEAD の /analytics/frame とハッシュ付き JS のみを配信する。D1、R2、secret、測定 ID、アプリの API は持たない。親から受け取った合成 ID または本番 ID と固定画面のイベントがそろうまで Google タグを取得しない。

隔離試験では `bun run build:analytics-frame <アプリの固定previewのorigin>` でその1版だけを親にした成果物を作る。`wrangler versions upload -c analytics-frame/wrangler.jsonc --tag <完全SHA>` の version URL を `FRAME_PREVIEW_URL` に指定し、同じ親を BASE_URL、DEMO_PREVIEW_URL に指定する。この検証版にはトラフィックを切り替えない。
