# Luster Web

配置は [docs/STRUCTURE.md](docs/STRUCTURE.md)、実行環境は [docs/TECHNOLOGY.md](docs/TECHNOLOGY.md) を参照する。

## 開発と確認

- Node 24 以上と Bun 1.4.4 を使う。`bun install --frozen-lockfile` で依存と Lefthook をインストールする。
- `bun run dev` で開発サーバーを起動する。`bun run format` で整形し、変更後に `bun run check` を通す。
- pre-commit は format、lint、typecheck を順に実行し、pre-push は単体テストを実行する。フックの再設定は `bun run prepare`。
- ページと API の変更はローカルの Workers で確認する。`bun run deploy:dry` で配布物を作り、`bun run start` で開く。Chromium の確認手順は [README](README.md#commands) にある。
- ウォレットの署名・再試行・受領記録を変えたら単体テストで確認する。Devnet 用の Playwright テスト（`inventory-draw.devnet`・`pay.devnet`）は実取引を送り共有在庫を使うので、明示依頼がある場合だけ専用のテスト鍵で実行する。共有 Devnet の抽選や本番へのデプロイも明示依頼がある場合だけ実行する。

### PR の作成と確認

1. `main` または対象の release ブランチを base に選び、[main の PR テンプレート](https://github.com/luster-finance/web/blob/main/.github/pull_request_template.md)から本文を作る。`gh` で作成する場合は記入した本文ファイルを `--body-file` に渡す。10 見出しと Testing の 3 項目、Checklist の 7 項目は元の文言と順序を保つ。完了した項目だけをチェックし、未チェックの理由は子箇条書きにする。Linked Issue には課題の完全 URL を貼る。
2. 最新の固定プレビューが発行されたら、本文の冒頭に「最新の固定プレビュー」とリンクを置き、プレビューに配信されたアプリのコミット SHA を添える。更新時は同じ案内を差し替える。
3. PR を開いたとき、本文や base を変更したとき、閉じた PR を開き直したとき、コミットを push したときに **Linked issue** の結果を確認する。この workflow か PR テンプレートを変えたときは、ローカルに `cmark-gfm` を入れて `bun test ./.github/tests/linked-issue.test.ts` を実行する（実際の PR 本文は検査しない）。

```md
- [ ] All screenshots and recordings use seeded data, fixtures, or mockups only.
  - CI の変更なのでスクリーンショットと録画はありません。
```

本文検査を含む `main` から新しく切った release ブランチには、その workflow が引き継がれる。検査の導入前に切った既存 release では、その PR の差分に workflow が入るか、release 側に取り込まれた時点で実行される。release 向けの動作を GitHub 上で確かめるときは、workflow が入った独立した `release/*` ブランチを base に使い、検証用 draft の本文だけを編集して同じ head SHA で失敗と成功を確認する。

### UI 変更時の layout shift 確認

[fix-layout-shift](.agents/skills/fix-layout-shift/SKILL.md) に従う。Phase 2 の計測スクリプトを書くときは、次の手順を優先する。

- 上記の `bun install --frozen-lockfile` の後、`bun run playwright install chromium ffmpeg` でブラウザと録画ツールを用意する。計測スクリプトでは `import { chromium } from "@playwright/test"` と `chromium.launch()` を使い、リポジトリ直下に作ったスクリプトを `bun run ./layout-shift.ts` で実行する。
- 各 source の操作要素判定は、ボタン自身の移動も数えられるように `const element = s.node instanceof Element ? s.node : s.node?.parentElement` で起点を選び、`interactive: !!element?.closest("a, button, input, select, textarea, [role=button], [role=tab]")` とする。
- スキルは録画を見て確認するよう求める。動画を再生できないときは、記録された移動の前後のフレームを ffmpeg で切り出して見て、そのことを報告する。

## ソースと文書の更新

- アプリ、スクリプト、テストは TypeScript で書く。公開済みの在庫メタデータは [公開仕様](docs/inventory.md) に従う。
- パスやモジュールを移動したら配置表、実行環境や bindings を変えたら技術文書、利用コマンドを変えたら README を同じ変更で更新する。
- Worker の署名鍵と CoinGecko API キーは Worker の bindings だけで読む。ブラウザと Worker が共有するコードは `src/` の該当する機能のディレクトリに置く（支払いと見積りは `src/pay/`）。
- contracts のプログラムと IDL を更新するときはクライアント、アドレス、照合テストを一緒に確認する。署名前のメッセージ照合と request ID の保存・再試行を維持する。
- 見た目を変えるときは [docs/DESIGN.md](docs/DESIGN.md) に従う。
