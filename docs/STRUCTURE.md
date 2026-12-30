# Web の配置

| パス                                                                                               | 担当                                                                                                           |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [src/app](../src/app)                                                                              | vinext App Router のページ、HTML レイアウト、API ルート                                                        |
| [src/site.tsx](../src/site.tsx)                                                                    | 全ページ共通のヘッダー・フッター・ナビゲーション                                                               |
| [src/market-page.tsx](../src/market-page.tsx)・[src/profile-page.tsx](../src/profile-page.tsx)     | ガチャと Profile の本文。後から届く値の枠（`.sk`）と未ログインの案内を最終寸法で出す                           |
| [src/draw-cost.tsx](../src/draw-cost.tsx)・[src/edition/draw-cost.ts](../src/edition/draw-cost.ts) | 抽選ボタンの近くに出す価格とネットワーク費用の行と、費用の読み取り・表示                                       |
| [src/by-rent-return.tsx](../src/by-rent-return.tsx)                                                | 保管料を返す版と返さない版の費用の名前を、同じ画面で同じ版にそろえる                                           |
| [src/market-catalog.tsx](../src/market-catalog.tsx)                                                | Market（`/market`）の本文                                                                                      |
| [src/page-frame.tsx](../src/page-frame.tsx)・[src/menu-press.ts](../src/menu-press.ts)             | メニューで押した画面の選択表示と、本文が確定するまでの最初の画面                                               |
| [src/route-motion.ts](../src/route-motion.ts)・[src/route-commit.ts](../src/route-commit.ts)       | 文書内の移動の動き（新しい本文のフェード）と、Vinext の確定更新との接続                                        |
| [src/app/(site)](../src/app/%28site%29)・[src/coin-grid.tsx](../src/coin-grid.tsx)                 | Gacha、Market、コイン単品、Profile と共有レイアウト。100枚のコインは個別の URL を持つ                          |
| [public/gacha](../public/gacha)                                                                    | Luster Coin Pack のパック画像と待機ループ                                                                      |
| [src/app/trade-demo](../src/app/trade-demo)                                                        | コイン #79 の出品・購入デモ。参加者、出品価格、売買履歴をタブ内に保存する。                                    |
| [src/routes.ts](../src/routes.ts)・[src/proxy.ts](../src/proxy.ts)                                 | 画面の定義、canonical URL と共有用メタデータ、廃止 URL の 301 転送                                             |
| [src/privy.ts](../src/privy.ts)・[src/privy-provider.ts](../src/privy-provider.ts)                 | セッションの状態と、ログイン・セッション復元時の Privy SDK 読み込み                                            |
| [src/privy-app.ts](../src/privy-app.ts)                                                            | オリジンに応じた公開用・確認用のPrivyアプリの選択                                                              |
| [src/wallet-access.ts](../src/wallet-access.ts)                                                    | 認証済みセッションに表示するアドレスの選択と、署名可能なウォレットの区別                                       |
| [src/phantom-wallet.ts](../src/phantom-wallet.ts)                                                  | Phantomが署名を断った時のつなぎ直しと、Devnetの文面への切り替え                                                |
| [src/account-menu.ts](../src/account-menu.ts)・[src/wallet-controls.ts](../src/wallet-controls.ts) | ヘッダーのアカウントの入口、メニューの口座の行とサインアウト、ページに対応するクライアントモジュールの読み込み |
| [src/operation-notice.ts](../src/operation-notice.ts)                                              | 操作の失敗を共有シェルまたは開いているシートに表示                                                             |
| [src/contracts](../src/contracts)                                                                  | 接続先とプログラム ID、抽選 SDK の写し                                                                         |
| [src/contracts/idl/sdk](../src/contracts/idl/sdk)                                                  | contracts の抽選 SDK の写し。手で直さず[入れ替える](TECHNOLOGY.md#抽選の-sdk)                                  |
| [worker](../worker)                                                                                | API の応答と索引                                                                                               |
| [worker/gacha.ts](../worker/gacha.ts)                                                              | 抽選の受付状態と、固定額の見積もりの署名（`/api/gacha/*`）                                                     |
| [src/inventory](../src/inventory)・[scripts](../scripts)                                           | コインの定義、公開 JSON の生成、ソース検査                                                                     |
| [public](../public)                                                                                | 元の URL で配信する画像とコインの公開 JSON                                                                     |
| [src/edition](../src/edition)・[src/v3](../src/v3)                                                 | Market の抽選と賞品表、Profile、各シート（コイン・結果）、インデックス API クライアント                        |
| [src/edition/pack-opening](../src/edition/pack-opening)                                            | 抽選送信後のパック開封、操作と結果への切り替え                                                                 |
| [src/edition/draw-audio.ts](../src/edition/draw-audio.ts)                                          | 出力先を切り替えられないブラウザーだけで、操作も動きもない時に、パックの音のAudioContextを作る                 |
| [src/edition/pack-opening/audio-context.ts](../src/edition/pack-opening/audio-context.ts)          | ボタンの操作で起動し、後から音の出力先につなぐ、ページ共通のAudioContext                                       |
| [src/edition/pack-opening/back-guard.ts](../src/edition/pack-opening/back-guard.ts)                | 開封中の「戻る」を1回だけ受け止める履歴の追加と、終わった後の取り除き                                          |
| [src/edition/pack-opening/tear-sound](../src/edition/pack-opening/tear-sound)                      | 開封画面から読み込む録音、剥がした距離から再生を予約する処理、素材の出所                                       |
| [src/edition/pack-opening/reveal-sound](../src/edition/pack-opening/reveal-sound)                  | 当選の音4本と、画面の時刻に合わせた再生、素材の出所。時刻の表は同じ階層の `fanfare.ts`                         |
| [scripts/reveal-sound](../scripts/reveal-sound)                                                    | 当選の音4本の書き出しと計測                                                                                    |
| [src/market](../src/market)                                                                        | コイン詳細の価格履歴の型（`PriceHistory`）とデモ系列                                                           |
| [src/gacha](../src/gacha)                                                                          | Market のデモ用の賞品表、排出率と期待値の計算、抽選の代金と見積もりの取得                                      |
| [docs/specs](specs)                                                                                | 画面仕様（[ガチャの再設計](specs/gacha-redesign.md)）                                                          |
| [worker/v3](../worker/v3)                                                                          | D1 インデックス、読み取り API、Solana アカウントのデコード                                                     |
| [migrations](../migrations)                                                                        | インデックス用 D1 のテーブル定義。配信前とローカル起動時に適用する                                             |
| [tests](../tests)・[e2e](../e2e)                                                                   | Bun の単体・契約テスト、Playwright のルート・転送・レイアウトシフト検査、Devnet 実取引テスト                   |
| [e2e/serve.ts](../e2e/serve.ts)・[e2e/test.ts](../e2e/test.ts)                                     | 固定のデータで開く試験用のWorkerと、外へ通信すると落ちる`test`                                                 |
| [e2e/fade-paint.ts](../e2e/fade-paint.ts)・[e2e/fade-pixels.ts](../e2e/fade-pixels.ts)             | フェードの終わりに濃さの値だけが下がったコマの判定と、番号付きの画像の撮影                                     |
| [.agents/skills/verify-luster-web](../.agents/skills/verify-luster-web)                            | エージェント用の画面確認手順と主要機能の確認表。`.claude`・`.codex` の skills から同じ場所を参照する           |

開発・公開コマンドは [README](../README.md)、ランタイムと bindings は [TECHNOLOGY](TECHNOLOGY.md)、コインの公開 JSON の項目と公開条件は [inventory](inventory.md)、発行済みの V3 は [inventory-v3](inventory-v3.md) に記録する。

[src/copy-button.ts](../src/copy-button.ts) は Profile、ヘッダーのメニュー、Add SOL のアドレスの全文コピーと結果通知を扱う。Profile とメニューはアイコン、Add SOL はアドレス全文を表示する塗りのボタンを使う。

[src/leaving-imports.ts](../src/leaving-imports.ts) は、WebKit がページを離れるときに取り消した React の部品の読み込みを、画面が残るか分かるまで保留にする。画面が残るかは [src/document-resume.ts](../src/document-resume.ts) で確かめる。

[src/menu-press-entry.ts](../src/menu-press-entry.ts) は `<head>` に埋め込むスクリプトで、画面の起動が終わる前に押したメニューの項目を、次のページまで選択中の見た目にする。

`src/i18n/` は表示言語の選択、翻訳、金額書式とヘッダーのメニュー（`switcher.tsx`）を扱う。メニューの開閉の状態とフォーカスは `src/site-menu.ts`、案内と公開リンクの行は `src/site-links.tsx` に置く。表示通貨は言語で決まり、`currencyFor`（`src/i18n/preferences.ts`）の1か所で決める。`worker/display-rates.ts` は表示用の ECB 参考レートを取得・検証する。

未登録URLの404画面は[src/app/(site)/[...path]/not-found.tsx](../src/app/%28site%29/%5B...path%5D/not-found.tsx)が共通レイアウト内に表示する。

[src/analytics](../src/analytics) が GA4 の計測フレームと型付きイベントを管理する。[計測仕様](analytics.md)。最近の抽選のティッカーは `src/edition/ticker.ts`、出す抽選の条件は `src/edition/recent-draws.ts`。

`analytics-frame/` は専用オリジンで計測フレームとその JS を返す。ビルドは `scripts/build-analytics-frame.ts`、タグの共通実装は `src/analytics/frame.ts`。

ブラウザ例外の初期化と送信前のフィルタは `src/instrumentation-client.ts` と `src/client-errors/`、React で捕捉した例外は `src/app/global-error.tsx` が扱う。受信側は `src/app/api/client-errors/route.ts` と `worker/client-errors.ts`。ビルド・登録・調査は [TECHNOLOGY.md](TECHNOLOGY.md#ブラウザ例外の調査) を参照。

`scripts/design-review/` は専用ビルドの状態一覧、模擬ウォレット、表示用APIを持つ。通常ビルドには含めない。

購入の新しい画面は、状態の判定が`src/gacha/purchase-view.ts`、読み直しと署名の順序が`src/gacha/purchase.ts`、表示が`src/edition/purchase-panel.ts`(パネルとSPの固定バー)、`src/edition/purchase-toast.ts`(署名の返事がない時、断られた時、確認できない時、返金した時のトースト)、`src/edition/purchase-result.ts`(結果のProof)にある。索引だけで分かる在庫の状態は`src/v3/pool.ts`が判定する。読み取りと送信の期限は`src/gacha/deadline.ts`、署名前の読み取りがHTTP 429になった時の読み直しは`src/gacha/purchase-rpc.ts`、チェーンと見積もりへの接続は`src/gacha/purchase-chain.ts`、保存した購入署名による結果復元と公開Proofの照合は`src/gacha/purchase-evidence.ts`、購入の保存は`src/gacha/purchase-record.ts`、ページへの差し込み口は`src/edition/purchase-source.ts`にある。確認用のビルドは、この差し込み口だけを模擬データ(`scripts/pr-preview/purchase-source.ts`)に替える。

[`src/edition/pack-reveal.ts`](../src/edition/pack-reveal.ts) は、確定済みの抽選を受け取って開封動画から既存の結果と Proof に切り替える。署名と結果の確認は `src/gacha/purchase-chain.ts` が行う。
