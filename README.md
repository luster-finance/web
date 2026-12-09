# web

Luster の無料コインガチャ（営業デモ）。架空コイン32枚の在庫から、1回につき丸ごと1枚を抽選してウォレットに割り当てます。
公開先は https://testnet.luster.finance です。パラメータなしは Solana Devnet（商談で使う接続先）、`?cluster=testnet` で Testnet（program 配置まで「準備中」）を表示します。以前の `?cluster=devnet` も Devnet のまま開けます。

- `/`・`/shop`: 封入候補と残数、無料で1回引く、結果と獲得履歴
- `/shop/<owl|aureus|kanei>`: 図案ごとの残数
- `/demo`: 在庫アカウントに記録された全抽選と最近の取引

`src/contracts/gacha.mjs` と `src/contracts/clusters.json` は [luster-finance/contracts](https://github.com/luster-finance/contracts) の `client/` をそのまま取り込んだものです。更新は contracts 側から複製します。番号1〜32と図案・シリアル（`LUS-DEMO-001`〜）の対応は `src/catalog.js` で決めています。

## Commands

```sh
bun install
bun run dev            # http://localhost:5173
bun run check          # unit tests + build
bun run e2e:local <luster_gacha.so>   # local validator, desktop Chromium + iPhone WebKit
BASE_URL=https://testnet.luster.finance bunx playwright test gacha.live            # Devnet
BASE_URL=https://testnet.luster.finance LIVE_CLUSTER=testnet bunx playwright test gacha.live
bun run deploy         # Cloudflare Worker luster-testnet -> testnet.luster.finance
```

実取引を伴う live テスト（`LIVE_DRAW=1 LIVE_KEYPAIR=<テスト専用鍵>`）は共有在庫を1枚使います。テスト専用の鍵とテスト用 SOL 以外は使わないでください。
