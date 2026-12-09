# Web の配置

| パス                                                                               | 担当                                                                         |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [src/app](../src/app)                                                              | vinext App Router のページ、HTML レイアウト、API ルート                      |
| [src/shop-page.tsx](../src/shop-page.tsx)                                          | クラスタとシリーズを反映した画面、ナビゲーション                             |
| [src/routes.ts](../src/routes.ts)・[src/shop-route.tsx](../src/shop-route.tsx)     | ルート名、ページ設定、canonical URL と共有用メタデータ                       |
| [src/privy.ts](../src/privy.ts)・[src/privy-provider.ts](../src/privy-provider.ts) | セッションの状態と、ログイン・セッション復元時の Privy SDK 読み込み          |
| [src/wallet-controls.ts](../src/wallet-controls.ts)                                | 各版の画面とウォレット機能の読み込み、Privy アカウント表示                   |
| [src/contracts](../src/contracts)                                                  | Solana プログラムのアドレス、IDL、型付きの instruction・receipt クライアント |
| [src/pay](../src/pay)                                                              | 共有の見積りバイト形式、流動性判定、トークン一覧                             |
| [worker](../worker)                                                                | API の応答、CoinGecko 呼び出し、見積りの署名                                 |
| [src/inventory](../src/inventory)・[scripts](../scripts)                           | V3 メタデータ定義、公開 JSON 生成、ソース検査                                |
| [public](../public)                                                                | 元の URL で配信する画像と V3 の公開 JSON                                     |
| [src/edition](../src/edition)・[src/v3](../src/v3)                                 | V3 のギャラリー、抽選、保有コイン、履歴とインデックス API クライアント       |
| [src/gacha](../src/gacha)                                                          | 抽選ページのデモ用の賞品表（tier・参考価格）、排出率と期待値の計算           |
| [docs/specs](specs)                                                                | 画面仕様（[ガチャの再設計](specs/gacha-redesign.md)）                        |
| [worker/v3](../worker/v3)                                                          | D1 インデックス、読み取り API、Solana アカウントのデコード                   |
| [tests](../tests)・[e2e](../e2e)                                                   | Bun の単体・契約テスト、Playwright のルート・ウォレット・validator テスト    |

開発・公開コマンドは [README](../README.md)、ランタイムと bindings は [TECHNOLOGY](TECHNOLOGY.md)、V3 メタデータの項目と公開条件は [inventory-v3](inventory-v3.md) に記録する。
