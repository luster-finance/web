# web

Luster の無料コインガチャ（営業デモ）。架空コイン32枚の在庫から、1回につき丸ごと1枚を抽選してウォレットに割り当てます。
公開先は https://testnet.luster.finance です。パラメータなしは Solana Devnet（商談で使う接続先）、`?cluster=testnet` で Testnet（program 配置まで「準備中」）を表示します。以前の `?cluster=devnet` も Devnet のまま開けます。

- `/`・`/shop`: 封入候補と残数、無料で1回引く、結果と獲得履歴
- `/shop/<owl|aureus|kanei>`: 図案ごとの残数
- `/demo`: 在庫アカウントに記録された全抽選と最近の取引

### Demo V2（Metaplex Core NFT）

**既定は Demo V2 です**（2026-12-09 に Devnet 配置・初期化を確認して切替）。1回の抽選で program `8CtYxApngpo6GBYEQKibzMZg98wnUBNkS4sMqU5TGvh2` が Core NFT を1枚発行します。以前の丸ごと1枚の割当（V1）は `?series=v1` で開けます（例: `/?series=v1`、`/demo?series=v1`）。既定は `src/main.js` の `DEFAULT_SERIES` で決めています。

- 抽選ボタンを押すたびにブラウザで16バイトの request ID を作り、署名前に localStorage（`luster-coin-nft-v2:<cluster>:<program>:<wallet>`）へ保存します。署名の拒否・送信失敗・有効期限切れ・再読み込みのあとは、同じ request ID で再試行します。受領記録の PDA が request ID ごとに決まるため、同じ意図から2枚発行されることはありません。
- 確認後は `readDraw` でシリアル・NFT アドレス・当選者・現在の所有者・メタデータを読み、在庫からそのシリアルが外れていることも照合します。移転済みの NFT は「現在の所有者」を表示します。
- `readInventory` が `null` なら「在庫がまだ初期化されていません」と表示し、抽選ボタンを出しません。
- V1 と Demo V2 は在庫・獲得履歴・localStorage を分けています。

`src/contracts/coin-nft.mjs`・`src/contracts/idl/coin_draw.json`・`src/contracts/nft-devnet.json`（Devnet の配置・初期化・抽選の証跡）は contracts の `client/` から複製したものです。

`src/contracts/gacha.mjs` と `src/contracts/clusters.json` は [luster-finance/contracts](https://github.com/luster-finance/contracts) の `client/` をそのまま取り込んだものです。更新は contracts 側から複製します。番号1〜32と図案・シリアル（`LUS-DEMO-001`〜）の対応は `src/catalog.js` で決めています。

## Commands

```sh
bun install
bun run dev            # http://localhost:5173
bun run check          # unit tests + build
bun run e2e:local <luster_gacha.so> [coin_draw.so]   # local validator (Agave 4.4+ for sBPF v3), desktop Chromium + iPhone WebKit
BASE_URL=https://testnet.luster.finance bunx playwright test gacha.live            # Devnet
BASE_URL=https://testnet.luster.finance LIVE_CLUSTER=testnet bunx playwright test gacha.live
bun run deploy         # Cloudflare Worker luster-testnet -> testnet.luster.finance
```

Demo V2 の live テストは `BASE_URL=https://testnet.luster.finance bunx playwright test nft.live` です。`LIVE_NFT_DRAW=1 LIVE_KEYPAIR=<テスト専用鍵>` で NFT を1枚発行し、`readDraw` で所有者を照合します。

実取引を伴う live テスト（`LIVE_DRAW=1 LIVE_KEYPAIR=<テスト専用鍵>`）は共有在庫を1枚使います。テスト専用の鍵とテスト用 SOL 以外は使わないでください。
