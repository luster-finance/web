# Web の配置

| パス                                                     | 担当                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [src/app](../src/app)                                    | vinext App Router のページ、HTML レイアウト、API ルート                      |
| [src/shop-page.tsx](../src/shop-page.tsx)                | クラスタとシリーズを反映した画面、ナビゲーション、ページタイトル             |
| [src/wallet-controls.ts](../src/wallet-controls.ts)      | 画面に応じた V1、Demo V2、有料券のウォレット機能の読み込み                   |
| [src/contracts](../src/contracts)                        | Solana プログラムのアドレス、IDL、型付きの instruction・receipt クライアント |
| [src/pay](../src/pay)                                    | 共有の見積りバイト形式、流動性判定、トークン一覧                             |
| [worker](../worker)                                      | API の応答、CoinGecko 呼び出し、見積りの署名                                 |
| [src/inventory](../src/inventory)・[scripts](../scripts) | V3 メタデータ定義、公開 JSON 生成、ソース検査                                |
| [public](../public)                                      | 元の URL で配信する画像と V3 の公開 JSON                                     |
| [tests](../tests)・[e2e](../e2e)                         | Bun の単体・契約テスト、Playwright のルート・ウォレット・validator テスト    |

開発・公開コマンドは [README](../README.md)、ランタイムと bindings は [TECHNOLOGY](TECHNOLOGY.md)、V3 メタデータの項目と公開条件は [inventory-v3](inventory-v3.md) に記録する。
