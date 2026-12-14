# Web の配置

| パス                                                                                                  | 担当                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [src/app](../src/app)                                                                                 | vinext App Router のページ、HTML レイアウト、API ルート                                                             |
| [src/site.tsx](../src/site.tsx)                                                                       | 全ページ共通のヘッダー・フッター・ナビゲーション                                                                    |
| [src/market-page.tsx](../src/market-page.tsx)・[src/profile-page.tsx](../src/profile-page.tsx)        | Market（`/`）と Profile（`/profile`）のサーバー描画。後から届く値の枠（`.sk`）を最終寸法で出す                      |
| [src/routes.ts](../src/routes.ts)・[src/proxy.ts](../src/proxy.ts)                                    | 2 ページの定義、canonical URL と共有用メタデータ、廃止 URL の 301 転送                                              |
| [src/privy.ts](../src/privy.ts)・[src/privy-provider.ts](../src/privy-provider.ts)                    | セッションの状態と、ログイン・セッション復元時の Privy SDK 読み込み                                                 |
| [src/wallet-controls.ts](../src/wallet-controls.ts)                                                   | ヘッダーのアカウント表示、ページごとのクライアントモジュールの読み込み                                              |
| [src/contracts](../src/contracts)                                                                     | Solana プログラムのアドレス、IDL、型付きの instruction・receipt クライアント                                        |
| [src/pay](../src/pay)                                                                                 | 共有の見積りバイト形式、流動性判定、トークン一覧                                                                    |
| [worker](../worker)                                                                                   | API の応答、CoinGecko 呼び出し、見積りの署名                                                                        |
| [src/inventory](../src/inventory)・[scripts](../scripts)                                              | 在庫メタデータ定義、公開 JSON 生成、ソース検査                                                                      |
| [public](../public)                                                                                   | 元の URL で配信する画像と 在庫の公開 JSON                                                                           |
| [src/edition](../src/edition)・[src/inventory](../src/inventory)                                      | Market の抽選と賞品表、Profile、各シート（コイン・結果・支払い・取引）、インデックス API クライアント               |
| [src/live-paid.ts](../src/live-paid.ts)                                                               | 円建てチケットのトークン払い（Market の支払いシートに表示）                                                         |
| [src/market](../src/market)                                                                           | 価格履歴（売買系列とデモ系列）、手数料・ロイヤリティの計算、マーケット API の型とクライアント、取引の組み立てと送信 |
| [src/live](../src/live)・[src/chain.ts](../src/chain.ts)                                              | ライブフィード（SSE）の接続・再接続、ブラウザが接続するクラスタと RPC                                               |
| [src/solana](../src/solana)                                                                           | ユーザー署名のトランザクションを署名前照合つきで送信・確認する共通処理                                              |
| [worker/indexer](../worker/indexer)・[worker/live](../worker/live)・[worker/market](../worker/market) | インデクサーの型付きクライアント、SSE の中継と設定、マーケットの読み取り API（`/api/market/*`）                     |
| [scripts/localnet.ts](../scripts/localnet.ts)                                                         | ローカル検証環境（validator・プログラム・プール・マーケット・インデクサー）の起動                                   |
| [src/gacha](../src/gacha)                                                                             | Market のデモ用の賞品表（tier・参考価格）、排出率と期待値の計算                                                     |
| [docs/specs](specs)                                                                                   | 画面仕様（[ガチャの再設計](specs/gacha-redesign.md)）                                                               |
| [docs/mocks](mocks)                                                                                   | アプリに組み込まない試作（[開封体験](mocks/lus-113/prototype/README.md)）                                           |
| [worker/coin-metadata](../worker/coin-metadata)                                                       | Core アセットアドレス別の公開メタデータと表裏画像                                                                   |
| [worker/inventory](../worker/inventory)                                                               | D1 インデックス、読み取り API（D1 版とインデクサー版 `live.ts`）、Solana アカウントのデコード                       |
| [tests](../tests)・[e2e](../e2e)                                                                      | Bun の単体・契約テスト、Playwright のルート・転送・レイアウトシフト・操作要素の見た目の検査、Devnet 実取引テスト    |

開発・公開コマンドは [README](../README.md)、ランタイムと bindings は [TECHNOLOGY](TECHNOLOGY.md)、在庫メタデータの項目と公開条件は [inventory](inventory.md) に記録する。

`src/i18n/` は表示言語・通貨の選択、翻訳、金額書式とヘッダーの切り替えを扱う。`worker/display-rates.ts` は表示用の ECB 参考レートを取得・検証する。

売買デモのページとクライアントは `src/app/trade-demo/` にある。専用プレビューの設定とデータの出所は [TECHNOLOGY.md](TECHNOLOGY.md#pr-11-の売買デモ) を参照。

[src/analytics](../src/analytics) が同意と型付きイベントを管理する。[計測仕様](analytics.md)。

ブラウザ例外の初期化と送信前のフィルタは `src/instrumentation-client.ts` と `src/client-errors/`、React で捕捉した例外は `src/app/global-error.tsx` が扱う。受信側は `src/app/api/client-errors/route.ts` と `worker/client-errors.ts`。ビルド・登録・調査は [TECHNOLOGY.md](TECHNOLOGY.md#ブラウザ例外の調査) を参照。

`analytics-frame/` は専用オリジンで計測フレームとその JS を返す。ビルドは `scripts/build-analytics-frame.ts`、タグの共通実装は `src/analytics/frame.ts`。
