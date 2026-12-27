# Webの脅威モデル

この文書はSolana Devnet上のWebアプリ(`testnet.luster.finance`)を対象とし、守る対象、信頼の割り当て、境界ごとの脅威とコード上の防御、公開済みの残存前提をまとめる。オンチェーン契約・ECVRF・資産保管と対象クラスターの確認事項は[contractsのMACHINE-THREAT-MODEL.md](https://github.com/luster-finance/contracts/blob/main/docs/MACHINE-THREAT-MODEL.md)、証明の形式とスロットハッシュ照合は[LUS-97-design.md](https://github.com/luster-finance/contracts/blob/main/docs/LUS-97-design.md)、精算Workerの運用と鍵管理は[SETTLER.md](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md)を参照し、ここでは繰り返さない。

## 脆弱性の報告

脆弱性の報告窓口は未決定である。未公開の脆弱性や再現手順は、公開のIssueやPull Requestに書かないこと。

## 守る対象

- **買い手のSOLと署名権限**。画面に表示した代金・プログラム・買い手以外の取引に署名させず、再読み込みや複数タブで二重に課金させない([src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts)、[src/privy.ts](../src/privy.ts))。
- **Workerの秘密情報と非公開資材**。見積もり署名鍵(`QUOTE_SIGNING_KEY`)、鍵付きRPC URL(`V3_RPC_URLS`)、非公開R2のsourcemap(`CLIENT_ERROR_MAPS`)を外部へ露出させない([wrangler.jsonc](../wrangler.jsonc)、[TECHNOLOGY.md#設定とデータ](TECHNOLOGY.md#設定とデータ)、[TECHNOLOGY.md#ブラウザ例外の調査](TECHNOLOGY.md#ブラウザ例外の調査))。
- **抽選結果と公開在庫データの完全性**。結果確定時にオンチェーンの証明を検証すること、および発行済みの公開JSON(`/inventory/`と`/inventory/v3/`)が契約の在庫ハッシュと一致し続けることを保つ([src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts)、[inventory.md](inventory.md)、[inventory-v3.md](inventory-v3.md))。
- **利用者の識別子と操作履歴の非漏洩**。WebからGA4に渡す操作データは、許可した画面名・イベント名・操作種別・取引モードに限定する。ブラウザ例外は診断に必要な項目だけを記録し、ウォレットアドレス・署名・メール・フォーム値・機密URLパラメータを含めない([analytics.md](analytics.md)、[TECHNOLOGY.md#ブラウザ例外の調査](TECHNOLOGY.md#ブラウザ例外の調査))。
- **受付と精算の可用性**。見積もりの発行回数を制限し、緊急時に見積もり発行を速やかに止められる状態を保つ([worker/gacha.ts](../worker/gacha.ts)、[DEPLOYMENT.md#見積もりを急いで止める](DEPLOYMENT.md#見積もりを急いで止める))。

## 信頼の割り当て

| 主体                                               | 任せる範囲                                                                       | 任せない範囲                                                                             | 出典                                                                                                                                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ブラウザ(利用者端末)                               | 署名前の見積もり・取引検証、結果確定時のECVRF証明検証、未完了購入のローカル保存  | 価格決定、見積もり署名、所有権の正本管理                                                 | [src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts)、[src/gacha/purchase-record.ts](../src/gacha/purchase-record.ts)                                                                                                        |
| Web Worker(`luster-testnet`)                       | 固定代金の見積もり署名、精算Workerへの事前予約、D1索引の更新・配信、為替検証     | 買い手の秘密鍵、ECVRF生成、NFTのカストディ                                               | [worker/gacha.ts](../worker/gacha.ts)、[worker/v3/api.ts](../worker/v3/api.ts)、[worker/display-rates.ts](../worker/display-rates.ts)                                                                                                 |
| ウォレットプロバイダー(Privy / Wallet Standard)    | 認証、埋め込み・外部Solanaウォレットでのトランザクション署名                     | 署名済み取引の無検証送信(ブラウザ側でメッセージ一致と署名を再検証する)                   | [src/privy.ts](../src/privy.ts)、[src/privy-provider.ts](../src/privy-provider.ts)、[src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts)                                                                                     |
| Solana RPCプロバイダー                             | 残高・プール・アカウント・取引状態の取得、取引送信、購入後のスロットハッシュ照合 | ブロック値の照合を1つのRPCだけで済ませること(精算後に2つのRPCの回答と照合する)           | [src/gacha/block-value.ts](../src/gacha/block-value.ts)、[worker/v3/indexer.ts](../worker/v3/indexer.ts)                                                                                                                              |
| インデックスDB(D1 `INDEX_DB`)                      | 一覧・詳細・保有コイン・最近の抽選の表示用キャッシュ                             | 抽選成否の確定、ログイン後の購入前受付判定(購入時はチェーンのプールと受付サービスを読む) | [worker/v3/api.ts](../worker/v3/api.ts)、[src/edition/purchase-source.ts](../src/edition/purchase-source.ts)、[src/gacha/purchase.ts](../src/gacha/purchase.ts)、[TECHNOLOGY.md#メニューの切り替え](TECHNOLOGY.md#メニューの切り替え) |
| 公開Proof専用R2(`ECVRF_PROOFS`)                    | 公開するProofの写しの保管                                                        | 取引への署名、抽選結果の正しさの判定                                                     | [wrangler.jsonc](../wrangler.jsonc)、[worker/ecvrf-proofs.ts](../worker/ecvrf-proofs.ts)、[src/gacha/purchase-evidence.ts](../src/gacha/purchase-evidence.ts)                                                                         |
| 精算Worker(`luster-settler`)とオンチェーン契約     | 予約・精算・返金・資産保管・抽選検証                                             | WebのUI描画と見積もり署名(境界仕様はcontracts側文書を参照)                               | [contractsのSETTLER.md](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md)、[contractsのMACHINE-THREAT-MODEL.md](https://github.com/luster-finance/contracts/blob/main/docs/MACHINE-THREAT-MODEL.md)              |
| 外部データと計測(Frankfurter ECB・GA4隔離フレーム) | 表示用の参考為替レート取得、隔離オリジン上での固定イベント送信                   | 抽選代金の算出、親ページのDOM・cookie・referrerの参照                                    | [worker/display-rates.ts](../worker/display-rates.ts)、[analytics.md](analytics.md)                                                                                                                                                   |

## 境界ごとの脅威と実装済みの防御

### 1. ブラウザ

- **改ざん・誤設定された見積もりへの署名**。`checkQuote`([src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))と`requestDrawQuote`([src/gacha/draw-quote.ts](../src/gacha/draw-quote.ts))が、プログラムID・買い手・チケットPDA・`nativeMint`・画面表示価格の一致、サーバー時刻基準の有効期限(0超〜120秒以下)、オンチェーン`PaidConfig`の`quoteSigner`一致、Ed25519署名を署名前の段階で検証する。
- **再読み込みや複数タブでの二重課金**。購入は`navigator.locks`によるタブ間排他と、送信前の署名・`lastValidBlockHeight`の`localStorage`保存を前提とする([src/edition/purchase-source.ts](../src/edition/purchase-source.ts)、[src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))。保存に失敗した場合と、更新用のロックを取れない場合は送信せず、再読み込み時は未完了購入を再開して再署名しない。
- **改ざんされた抽選結果の表示**。結果確定時に`resultOf`([src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))が`verifyEcvrfDelivery`で証明を検証し、購入スロットと同一スロットでの精算を拒否する。Profileの抽選履歴([src/edition/profile.ts](../src/edition/profile.ts))はその保存結果を表示する。
- **閉鎖後のProofの照合**。ブラウザの`verifySavedProof`([src/gacha/purchase-evidence.ts](../src/gacha/purchase-evidence.ts))は、まず確定済みの取引履歴からProofを復元する。復元できず両アカウントが閉鎖済みと確認できた場合は、同一オリジンの公開Proofの写しを使う。写しは確定済みの取引履歴と保存済みの購入情報に照らして検証し、照合できなければ検証済みと表示しない。
- **計測や例外送信からの情報漏洩**。GA4は本番ホストかつ専用の計測オリジン([src/analytics/events.ts](../src/analytics/events.ts) `productionFrame`、[src/app/layout.tsx](../src/app/layout.tsx))のsandbox iframe(`allow-scripts allow-same-origin`、`referrerPolicy="no-referrer"`、`MessageChannel`)へ隔離する。計測フレームは読み込み元と送信先をCSPで限定する。Webから受け取った画面名・イベント名・操作種別・取引モードを検証し、固定のページ情報を添えてGA4に送る([src/analytics/channel.ts](../src/analytics/channel.ts)、[src/analytics/document.ts](../src/analytics/document.ts)、[src/analytics/events.ts](../src/analytics/events.ts)、[src/analytics/frame.ts](../src/analytics/frame.ts))。保留中取引の照合はブラウザ内でSHA-256ハッシュ化し送信しない([src/analytics/browser.ts](../src/analytics/browser.ts))。ブラウザ例外([src/client-errors/browser.ts](../src/client-errors/browser.ts)、[src/client-errors/event.ts](../src/client-errors/event.ts))は外部Sentryへ送らず同一オリジンへ`credentials: "omit"`・`redirect: "error"`で送り、送信前に、イベントID、リリース、例外の型・捕捉経路・スタック位置、直近の操作履歴を許可した項目に絞る。
- **レビュー用コードやsourcemapの本番公開**。`scripts/check-public-build.ts`([`.github/workflows/check.yml`](../.github/workflows/check.yml))がレビュー用模擬コードと廃止経路の混入を目印の文字列でCI検出し、`scripts/client-error-build.ts`と`public/.assetsignore`が`.map`ファイルの公開出力を防ぐ。

### 2. Web Worker

- **見積もりAPIの乱用**。`drawQuote`([worker/gacha.ts](../worker/gacha.ts))が買い手アドレス(32バイトbase58)と`requestId`(8または16バイトのhex)を検証し、`QUOTE_BUYERS`(空や1件でも誤記があれば全員拒否)と3段のRate Limit(IPでIPv6は/64単位、買い手、全体。`QUOTE_BUYERS="*"`時は3つ必須)を順に適用する。 `QUOTE_REQUEST_ID`が未設定または`compatible`なら8バイトと16バイトの両方を受け付ける。公開版の設定は`timed-only`([wrangler.jsonc](../wrangler.jsonc))で、8バイトだけを受け付け、16バイトには`LegacyRequestId`を返し、ブラウザは再読み込みを案内する([src/gacha/draw-quote.ts](../src/gacha/draw-quote.ts)、[src/gacha/purchase-view.ts](../src/gacha/purchase-view.ts))。
- **非公開ルートと外部為替の異常**。`worker/entry.ts`は本番モードで`/design-review`・`/api/design-rpc`に404を返す。`wrangler.jsonc`は`workers_dev: false`・`preview_urls: false`・`redact_query_string: true`を設定する。`referenceSnapshot`([worker/display-rates.ts](../worker/display-rates.ts))はECB4通貨の基準通貨EUR・同一観測日・7日未満・正の有限値を検証する。
- **PRプレビューからの認証情報流出**。PRプレビューは秘密情報・ストレージ・署名機能を持たない隔離Worker([wrangler.pr-preview.jsonc](../wrangler.pr-preview.jsonc))で分離し、GitHub ActionsのビルドジョブにCloudflare認証情報を渡さない([PR-PREVIEW.md](PR-PREVIEW.md))。
- **公開Proofの配信**。`/ecvrf-proofs/`は専用R2(`ECVRF_PROOFS`)から公開用JSONを配信する。受け付けるのはGETとHEADだけで、署名を行わない([worker/ecvrf-proofs.ts](../worker/ecvrf-proofs.ts))。隔離PRプレビューにはこのR2バインディングを設定しない([wrangler.pr-preview.jsonc](../wrangler.pr-preview.jsonc))。

### 3. ウォレットプロバイダー(Privy / Wallet Standard)

- **セッション切替・ログアウト直後の誤署名**。`signTransaction`([src/privy.ts](../src/privy.ts))は要求アドレスが現在のセッションのウォレットと違えば署名を拒否する。`sign`([src/privy-provider.ts](../src/privy-provider.ts))はそのアドレスのウォレットが接続中でなければ拒否し、`solana:devnet`を指定して署名を求める。
- **ウォレットによる取引改変と別ネットワーク接続**。`purchaseChain`([src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))は署名前に、使うRPCがDevnetであることを`getGenesisHash()`で確認し、署名後にウォレットから返された取引を検証してから送信する。署名後にセッションが変わった場合(`!active()`)は送信しない。
- **表示と違う金額への署名**。Privyの確認画面を省くのは、外部ウォレットを使わずにログインしたと分かる買い手が、本人に結び付いた埋め込みウォレットでガチャの代金を払う署名だけとする。結び付いたウォレットがこのサイトの埋め込みウォレット(Privyでの種類は`privy`か`privy-v2`)だけなら、メールでもGoogleでも、再読み込みや再訪の後も省く。Privyが渡すアカウントの一覧に、スマートウォレット、ほかのサイトのウォレット、Farcaster、知らない種類があれば、外部ウォレットと同じに数える([src/wallet-access.ts](../src/wallet-access.ts))。使っている版のPrivyが対応していない種類は、Privyが一覧から除くので数えない。どの場合も、省くのは本人に結び付いた埋め込みウォレットの署名に限る。外部ウォレットも結び付いている買い手は、今回のログインがメールかGoogleだったことを利用者のIDと一緒に`localStorage`へ残した時だけ省き、値がない、読めない、別の利用者のものなら確認画面を出す([src/privy.ts](../src/privy.ts))。さらに、押した時に価格とネットワーク費用が画面に見えていて、購入直前に読み直した額がどちらも表示を超えない場合に限り、それ以外は確認画面を出す。価格か費用の文字が同じ行のほかの文字と重なるか、行の横へはみ出すか、一部でも隠れていれば、見えていないとする([src/gacha/draw-wallet-ui.ts](../src/gacha/draw-wallet-ui.ts)、[src/edition/draw-amounts.ts](../src/edition/draw-amounts.ts))。ページの読み込みをはさんでガチャへ移った押下では、確認画面を必ず出す([src/edition/draw-intent.ts](../src/edition/draw-intent.ts))。見積もりの代金が画面の価格と違えば署名を求めない。署名を求める前に買い手が別のページへ移り始めたら、購入をそこで終える。メニューの移動は、今のページを押し直して取り消せば購入が続く([src/edition/market.ts](../src/edition/market.ts)、[src/menu-press.ts](../src/menu-press.ts))。外部ウォレットの署名には、この指定を渡さない([src/privy-provider.ts](../src/privy-provider.ts))。
- **意図しない外部ウォレット接続**。Privy設定で`shouldAutoConnect: false`を指定し、`linkedAccounts`に紐づくSolanaウォレットのみをセッション対象とする([src/privy-provider.ts](../src/privy-provider.ts))。

### 4. Solana RPC

- **RPCの応答停滞**。`rpcClient`([worker/v3/indexer.ts](../worker/v3/indexer.ts))は複数URLのフェイルオーバーとタイムアウト(インデックス10秒、見積もり2秒)を持つ。
- **単一RPCによるブロック値の誤応答**。`checkBlockValue`([src/gacha/block-value.ts](../src/gacha/block-value.ts))は精算後に2つのRPCプロバイダー(`api.devnet.solana.com`と`solana-devnet.api.onfinality.io/public`)へタイムアウト付きで問い合わせ、`readEcvrfSlotHash`で記録済みスロットハッシュと照合する。不一致時はエラー警告を出し、再抽選ボタンを外す([src/edition/purchase-result.ts](../src/edition/purchase-result.ts))。
- **各照会の無期限待機**。ブラウザの購入前読み取り・準備・送信および購入追跡の各照会に`within`で期限を設ける([src/gacha/purchase.ts](../src/gacha/purchase.ts)、[src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))。

### 5. インデックスデータベース(D1 `INDEX_DB`)

- **SQLインジェクションと入力不正**。`worker/v3/api.ts`と`worker/v3/indexer.ts`のSQLはプリペアドステートメントのバインド変数を使い、`status`・`owner`・`page`・`limit`・`serial`・`signature`を検証する。
- **同時実行による不整合書き込み**。`runIndex`([worker/v3/indexer.ts](../worker/v3/indexer.ts))は条件付きupsertで120秒リースを取得し、全書き込みバッチの先頭にリース照合の`fence`を入れて上書きを防ぐ。複数表を組み合わせる一覧・詳細の表示読み取りは`db.batch`で単一スナップショットとして返す([worker/v3/api.ts](../worker/v3/api.ts))。
- **WorkerのメタデータJSON取得**。`metadataFetcher`([worker/v3/api.ts](../worker/v3/api.ts))はJSONを取得するとき、先頭が`https://testnet.luster.finance/inventory/`に一致するURIのみを対象にする。
- **古いインデックスによる誤った購入判断**。表示にはインデックスを使う。ログイン後の購入前確認ではチェーンのプールと受付サービスを読み、購入後はオンチェーンの購入記録と証明で結果を、返金記録で買い手への支払いを確認する([src/edition/purchase-source.ts](../src/edition/purchase-source.ts)、[src/gacha/purchase.ts](../src/gacha/purchase.ts)、[TECHNOLOGY.md#メニューの切り替え](TECHNOLOGY.md#メニューの切り替え))。

### 6. Workerが保持する署名鍵と精算接続

- **署名鍵の流出と誤鍵署名**。本番の`QUOTE_SIGNING_KEY`はCloudflare Workers secretsに置き、リポジトリへ保存しない([TECHNOLOGY.md#設定とデータ](TECHNOLOGY.md#設定とデータ))。`signerFrom`([worker/quote-signer.ts](../worker/quote-signer.ts))が64バイト長と鍵ペア整合を検証し、`drawQuote`([worker/gacha.ts](../worker/gacha.ts))がオンチェーン`PaidConfig.quoteSigner`との一致を確認する。
- **金額改ざんと未予約署名**。見積もり代金は`src/gacha/draw-price.json`の固定`lamports`のみから読み、有効期限は90秒固定とする。署名前にService Binding `SETTLER`(`luster-settler`の`SettlerEntrypoint`)へチケット単位で予約し、`reserved`かつ期限が足りる応答を得た時だけ署名する。2秒のタイムアウトや異常応答では署名しない([worker/gacha.ts](../worker/gacha.ts)、[contractsのSETTLER.md#interface-for-web](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md#interface-for-web))。
- **緊急停止**。`QUOTE_BUYERS`を除いた登録済み`stop`バージョンへ配分を切り替え、続けて精算Workerを止める手順を備える([DEPLOYMENT.md#見積もりを急いで止める](DEPLOYMENT.md#見積もりを急いで止める))。

### 7. コントラクト境界

- **SDK・プログラムID・アカウントサイズの食い違い**。`src/contracts/idl/sdk`は`scripts/import-contracts-sdk.ts`でcontractsの特定コミットから取り込み、コミットと各ファイルのblobを`source.json`に記録する。プログラムID一致とアカウントサイズ一致を単体テストで検証する([TECHNOLOGY.md#抽選の-sdk](TECHNOLOGY.md#抽選の-sdk)、[src/contracts/idl/sdk/source.json](../src/contracts/idl/sdk/source.json)、[src/gacha/network-cost.ts](../src/gacha/network-cost.ts))。
- **公開在庫JSONの改変**。`tests/inventory.sha256`と`tests/inventory.test.ts`が全コインJSONのSHA-256を固定する([inventory.md](inventory.md)、[inventory-v3.md](inventory-v3.md))。
- **オンチェーン側の権限・保管・支払い・ECVRF**。[contractsのMACHINE-THREAT-MODEL.md](https://github.com/luster-finance/contracts/blob/main/docs/MACHINE-THREAT-MODEL.md)を参照する。

## 公開済みの残存前提と限界

- **Rate Limitの拠点分散**。Web側のRate LimitはCloudflareの拠点ごとに分かれて遅れて反映されるため、厳密な全体上限にならない。全体上限は精算Worker側で設ける([TECHNOLOGY.md#抽選の見積もり](TECHNOLOGY.md#抽選の見積もり)、[Cloudflare Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy))。
- **緊急停止前の発行済み見積もり**。Webの見積もりを止める前に発行済みの見積もりは最長90秒有効である([DEPLOYMENT.md#止めた後に起きること](DEPLOYMENT.md#止めた後に起きること))。
- **ブロック値照合の限界**。ブラウザの照合はチェーンが値を保持する短時間に限られ、時間内に終わらなければ未照合(`unchecked`)で確定する。照合に使う2つのRPCプロバイダーの独立性は確認していない([TECHNOLOGY.md#設定とデータ](TECHNOLOGY.md#設定とデータ)、[src/gacha/block-value.ts](../src/gacha/block-value.ts)、[contractsのLUS-97-design.md#check-the-recorded-slot-hash](https://github.com/luster-finance/contracts/blob/main/docs/LUS-97-design.md#check-the-recorded-slot-hash))。
- **テスト用直接署名パラメーター**。`?signer=injected`は自動実行のテスト鍵向けにPrivyを経由せずWallet Standardウォレットで署名する経路である。取引の照合と利用者のウォレットでの承認は通常の経路と同じに行う([README.md](../README.md)、[src/privy.ts](../src/privy.ts)、[src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))。
- **ブラウザ制限による欠測と購入前提**。Cookie・`localStorage`・Web Locksの制約や確認前のタブ終了により、GA4計測やブラウザ内購入履歴が欠測する場合がある。購入処理自体はタブ間の排他(Web Locks)と送信前の`localStorage`保存を前提とする([analytics.md](analytics.md)、[src/edition/purchase-source.ts](../src/edition/purchase-source.ts)、[src/gacha/purchase-chain.ts](../src/gacha/purchase-chain.ts))。
- **契約・精算Worker側の残存前提**。運営による精算停止、返金、権限、鍵管理、対象クラスターの確認事項、精算Workerの受付上限に関する前提は[contractsのMACHINE-THREAT-MODEL.md](https://github.com/luster-finance/contracts/blob/main/docs/MACHINE-THREAT-MODEL.md)と[SETTLER.md](https://github.com/luster-finance/contracts/blob/main/docs/SETTLER.md)を参照する([src/gacha/purchase-view.ts](../src/gacha/purchase-view.ts) `proofLimits`)。
