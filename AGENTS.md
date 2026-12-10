# Luster Web

Solana Devnet のコインガチャと円建てチケットを `testnet.luster.finance` で提供する。ページは Market（`/`）と Profile（`/profile`）の 2 つ。画面・API・契約クライアントの配置は [docs/STRUCTURE.md](docs/STRUCTURE.md)、実行環境は [docs/TECHNOLOGY.md](docs/TECHNOLOGY.md) を参照する。

## 開発と確認

- Node 24 以上と Bun 1.4.4 を使う。`bun install --frozen-lockfile` で依存と Lefthook をインストールする。
- `bun run dev` で開発サーバーを起動する。`bun run format` で整形し、変更後に `bun run check` を通す。
- pre-commit は format、lint、typecheck を順に実行し、pre-push は単体テストを実行する。フックの再設定は `bun run prepare`。
- ページと API の変更はローカルの Workers で確認する。`bun run deploy:dry` で配布物を作り、`bun run start` で開く。Chromium の確認手順は [README](README.md#commands) にある。
- ウォレットの署名・再試行・受領記録を変えたら単体テストと Devnet 用の Playwright テスト（`inventory-draw.devnet`・`pay.devnet`）で確認する。共有 Devnet の抽選や本番へのデプロイは明示依頼がある場合だけ実行する。

### UI 変更時の layout shift 確認

[fix-layout-shift](.agents/skills/fix-layout-shift/SKILL.md) に従う。Phase 2 の計測スクリプトを書くときは、次の手順を優先する。

- 上記の `bun install --frozen-lockfile` の後、`bun run playwright install chromium ffmpeg` でブラウザと録画ツールを用意する。計測スクリプトでは `import { chromium } from "@playwright/test"` と `chromium.launch()` を使い、リポジトリ直下に作ったスクリプトを `bun run ./layout-shift.ts` で実行する。
- 各 source の操作要素判定は、ボタン自身の移動も数えられるように `const element = s.node instanceof Element ? s.node : s.node?.parentElement` で起点を選び、`interactive: !!element?.closest("a, button, input, select, textarea, [role=button], [role=tab]")` とする。

## ソースと文書の更新

- アプリ、スクリプト、テストは TypeScript で書く。公開済みの 在庫メタデータは [公開仕様](docs/inventory.md) に従う。
- パスやモジュールを移動したら配置表、実行環境や bindings を変えたら技術文書、利用コマンドを変えたら README を同じ変更で更新する。
- Worker の署名鍵と CoinGecko API キーは Worker の bindings だけで読む。ブラウザと Worker が共有するコードは `src/pay/` に置く。
- contracts のプログラムと IDL を更新するときはクライアント、アドレス、照合テストを一緒に確認する。署名前のメッセージ照合と request ID の保存・再試行を維持する。
- 見た目を変えるときは [docs/DESIGN.md](docs/DESIGN.md) に従う。
