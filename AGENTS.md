# Luster Web

Solana Devnet のコインガチャを固定の SOL 代金で `testnet.luster.finance` に提供する。Gacha（`/`）、Market（`/market`）、コイン単品（`/coins/NN`）、Profile（`/profile`）に加え、タブ内で売買を試せるデモ（`/trade-demo`）がある。画面・API・契約クライアントの配置は [docs/STRUCTURE.md](docs/STRUCTURE.md)、実行環境は [docs/TECHNOLOGY.md](docs/TECHNOLOGY.md) を参照する。

## 開発と確認

- Node 24 以上と Bun 1.4.4 を使う。`bun install --frozen-lockfile` で依存と Lefthook をインストールする。
- `bun run dev` で開発サーバーを起動する。`bun run format` で整形し、変更後に `bun run check` を通す。
- pre-commit は format、lint、typecheck を順に実行し、pre-push は単体テストを実行する。フックの再設定は `bun run prepare`。
- ページと API の変更はローカルの Workers で確認する。`bun run deploy:dry` で配布物を作り、`bun run start` で開く。Chromium の確認手順は [README](README.md#commands) にある。
- 画面を変更したら[verify-luster-web](.agents/skills/verify-luster-web/SKILL.md)でPCとSPの動作と証跡を確認する。
- ウォレットの署名・再試行・受領記録を変えたら単体テストで確認する。Devnet 用の Playwright テスト（`purchase.devnet`）は実取引を送り共有在庫を使うので、明示依頼がある場合だけ、鍵を読まない署名のコマンドで実行する。共有 Devnet の抽選や本番へのデプロイも明示依頼がある場合だけ実行する。

### PRの作成と確認

1. 開発のPRは`release/testnet-v3-8857e596`をbaseに選び、[main の PR テンプレート](https://github.com/luster-finance/web/blob/main/.github/pull_request_template.md)から本文を作る。`gh`で作成する場合は記入した本文ファイルを`--body-file`に渡す。10見出しとTestingの3項目、Checklistの7項目は元の文言と順序を保つ。完了した項目だけをチェックし、未チェックの理由は子箇条書きにする。Linked IssueにはGitHub issueの完全URLを貼る。
2. 最新の固定プレビューが発行されたら、本文の冒頭に「最新の固定プレビュー」とリンクを置き、プレビューに配信されたアプリのコミットSHAを添える。更新時は同じ案内を差し替える。
3. PRを開いたとき、本文やbaseを変更したとき、閉じたPRを開き直したとき、コミットをpushしたときに**Linked issue**の結果を確認する。このworkflowかPRテンプレートを変えたときは、ローカルに`cmark-gfm`を入れて`bun test ./.github/tests/linked-issue.test.ts`を実行する(実際のPR本文は検査しない)。

```md
- [ ] All screenshots and recordings use seeded data, fixtures, or mockups only.
  - CI の変更なのでスクリーンショットと録画はありません。
```

本文検査は開発のbaseにも入っており、mainのPRテンプレートを読む。release向けの動作をGitHub上で確かめるときは、workflowが入った独立した`release/*`ブランチをbaseに使い、検証用draftの本文だけを編集して同じhead SHAで失敗と成功を確認する。

### UI変更時のlayout shift確認

[fix-layout-shift](.agents/skills/fix-layout-shift/SKILL.md)に従う。Phase 2の計測スクリプトを書くときは、次の手順を優先する。

- 上記の`bun install --frozen-lockfile`の後、`bun run playwright install chromium ffmpeg`でブラウザと録画ツールを用意する。計測スクリプトでは`import { chromium } from "@playwright/test"`と`chromium.launch()`を使い、リポジトリ直下に作ったスクリプトを`bun run ./layout-shift.ts`で実行する。
- 各sourceの操作要素判定は、ボタン自身の移動も数えられるように`const element = s.node instanceof Element ? s.node : s.node?.parentElement`で起点を選び、`interactive: !!element?.closest("a, button, input, select, textarea, [role=button], [role=tab]")`とする。
- スキルは録画を見て確認するよう求める。動画を再生できないときは、記録された移動の前後のフレームをPATH上の`ffmpeg`で切り出して見て、そのことを報告する。

## ソースと文書の更新

- アプリ、スクリプト、テストは TypeScript で書く。コインの公開 JSON と画像は [公開仕様](docs/inventory.md)、発行済みの V3 は [V3 の仕様](docs/inventory-v3.md) に従う。
- パスやモジュールを移動したら配置表、実行環境や bindings を変えたら技術文書、利用コマンドを変えたら README を同じ変更で更新する。
- Worker の署名鍵は Worker の bindings だけで読む。ブラウザと Worker が共有するコードは `src/` の該当する機能のディレクトリに置く（抽選の代金と見積もりは `src/gacha/`）。
- contracts のプログラムと IDL を更新するときはクライアント、アドレス、照合テストを一緒に確認する。署名前のメッセージ照合と request ID の保存・再試行を維持する。
- 画面の文言・表示項目・言語や通貨・機能範囲を決めるときは、[docs/PRODUCT.md](docs/PRODUCT.md)で製品の原則と未決定事項を確認する。
- 認証・署名・API・鍵・外部通信・ログや計測を変えるときは、[docs/SECURITY.md](docs/SECURITY.md)で信頼の境界と実装済みの防御を確認する。
