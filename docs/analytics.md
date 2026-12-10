# Web の利用計測

対象は `testnet.luster.finance` の Web 専用 GA4 ストリーム。Settings の Analytics は初回 Off。オンにするとその時点の画面から計測する。初回訪問前の操作や、オンにする前に保存された結果は送らない。言語・通貨と同じホストの cookie `luster_analytics` に明示選択を1年間保存する。欠落、不正値、保存失敗は Off。撤回時は計測フレームを破棄し、同一オリジンの別タブにも知らせる。

## イベント

| イベント           | 単位と発火条件                                                                                                              | 送るパラメータ                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| page_view          | Market、Profile、利用可能な取引デモの初回表示と別画面への遷移。明示リロードは新しい閲覧                                     | screen_name = market / profile / trade_demo              |
| coin_detail_open   | Market または Profile のコイン詳細シートを開いたとき。シリアル切替、データ更新は除外                                        | なし                                                     |
| login_start        | 未ログインの利用者が Privy ログインまたは直接ウォレット接続を開始                                                           | なし                                                     |
| login              | その開始に対応する Privy の認証成功または直接接続の成功。セッション復元、既ログインの通知、署名、決済用ウォレット接続は除外 | なし                                                     |
| operation_start    | 新しい抽選 intent の作成、または実取引・デモの確認シートが開いたとき                                                        | operation、transaction_mode                              |
| operation_complete | 次表の成立を一度だけ記録                                                                                                    | operation、transaction_mode                              |
| operation_cancel   | 出品取消またはオファー取消のチェーン確定                                                                                    | operation = delist / cancel、transaction_mode = on_chain |

| operation                | main の確認条件                                                                                                 | 稼働リリース枝の UI                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| draw                     | Edition 抽選レシート、受領者の所有、乱数再計算の一致                                                            | 抽選あり                                 |
| paid_draw                | 有料レシートの request ID、受領者、コレクション、保有者の一致                                                   | 有料抽選あり。稼働版の既存受領確認を使用 |
| list / buy               | デモの出品・購入は sessionStorage への保存成功。署名取引は送信した取引の confirmed / finalized と成功ステータス | デモのみ                                 |
| reprice / offer / accept | 出品の価格変更、オファーの作成・受諾の署名取引が確定                                                            | 該当 UI なし                             |
| delist / cancel          | 出品取消・オファー取消が確定。operation_cancel のみ                                                             | 該当 UI なし                             |

`transaction_mode=on_chain` はテスト用チェーンでの操作。`demo` は取引デモの出品・購入のみ。デモの参加者切替、初期データ、リセットに成立はない。コインに表示される参考価格や記録済みの抽選アニメーションも計測対象外。即売の売り手側、対向ウォレットの同期、シートを閉じる、署名拒否・失敗の件数から売却・取消の成立を推定しない。支払画面、抽選結果、オッズ、証明、履歴などのシートは独立した page_view に数えない。404 と API も除外する。

抽選の request ID と送信済み取引の署名は、操作名とともにブラウザ内で SHA-256 に変換し、同意中に作成された未確認取引だけを照合する。既存のローカル intent / 署名確認が成功したときに Web Locks で一度だけ消費する。24時間以内・最大100件。保存やロックが使えない場合、期限超過、以前の版の取引、確認前のタブ終了による欠測は許容する。ウォレット、署名、注文 ID、ハッシュ、商品名、金額、メール、自由記述は送らない。開始・成立とも再表示や非同期通知から生成しない。

## 稼働前の設定と照合

1. PM は Web 専用ストリームの「拡張計測」を全て無効にする。履歴の変更による自動画面表示、スクロール、外部クリック、フォームの計測も確認する。Google シグナル、広告のパーソナライズ、自動ユーザー提供データ収集、追加のタグ配信先・広告連携を無効にする。
2. 「管理 → カスタム定義」でイベントスコープのディメンション `operation`、`transaction_mode`、`screen_name` を同名のイベントパラメータに登録する。PM は測定 ID を Tech Lead に渡す。Tech Lead は承認したリリースの本番 Worker だけに公開変数 `GA4_MEASUREMENT_ID` を設定する。空欄が既定。発行先ホスト、ID 形式、利用者の同意がすべて揃ってから、タグを独立した sandbox フレームに読み込む。
3. フレームは元ページの DOM、cookie、referrer を読めない。送信先は Google タグと GA 収集の指定ホストに限定し、設定とイベントに固定のページ URL・タイトル・referrer を渡す。自動 page_view と Google 広告機能を無効化し、計測を許可しても Google 用 cookie は保存しない。リロードやタブをまたぐユーザー数・セッション数の分析には使わない。
4. 固定 preview の SHA は Cloudflare の version tag と Git で照合する。通常アクセスでは設定を On にしてもタグ取得と収集は0件。Playwright がブラウザ内でのみ空の ID を合成 ID に差し替える。タグ・収集先をインターセプトし、実データを GA に送らずに同じ UI を操作する。通常の CI はテスト用タグを使う。実タグは合成 ID 向けの gtag.js をローカルに保存し、下記の GA4_TAG_FILE を指定する。
5. 本番配信後、Tech Lead は許可済みのブラウザで固定ページ名、同意前後、リロードと中断、成立1件をネットワークと GA4 の Realtime で照合する。DebugView を使う場合は管理下のテスト端末のデバッグモードでパラメータを確認する。通常の本番イベントに debug_mode を一律追加しない。集計への反映には24～48時間かかる場合がある。
6. 「探索 → 自由形式」で行を operation、列を transaction_mode、指標を Event count にする。フィルタを event name = operation_complete とし、成立を集計する。取消は operation_cancel、開始は operation_start の別表で確認する。Events レポートと同じ期間・ストリームで合計を照合する。設定前の期間はカスタムディメンションで遡及集計できない。

```sh
bun run check
bun run deploy:dry
BASE_URL=<固定previewのorigin> DEMO_PREVIEW_URL=<同じorigin> \
  GA4_TAG_FILE=<ローカルに保存した合成ID用gtag.js> \
  bun run playwright test analytics.spec.ts --project=desktop-chromium
```

Google 公式資料：[手動 pageview](https://developers.google.com/analytics/devguides/collection/ga4/views)、[タグ設定](https://developers.google.com/analytics/devguides/collection/ga4/reference/config)、[拡張計測](https://support.google.com/analytics/answer/9216061)、[同意](https://developers.google.com/tag-platform/security/concepts/consent-mode)。
