# LUS-82 と verify-luster-web の確認記録

対象の head は `4530c20da87a48036f9eae6844aeced8e68d96fb`（基点 `39d46cc`、release/testnet-v3-8857e596）。確認は 2026-12-11 UTC に行った。

## アプリ側の試行の限界

この試行では、アプリの不具合を修正していない。未担当で、ローカルの画面操作から再現できる未完了の Web issue は見つからなかった（LUS-85 は CI のリンク検査、LUS-57 は RPC のトレース）。LUS-82 も基点では再現しない。未サインインの間は `started` が false のままで、在庫の読込から `Draw now` が再描画されないため、押下中に在庫応答が届いても最初の押下で Privy が開く。

追加したのは、その振る舞いを Chromium と WebKit で固定する経路試験だけ。下の変異は、試験が退行を検出できることを示すものにすぎず、基点の不具合や修正を示すものではない。`loadIndex` が常に `render()` を呼ぶよう一時的に書き換え（未コミット）、両エンジンで Privy が開かずに失敗することを確かめた。

| | Chromium 1440 | WebKit 390 |
| --- | --- | --- |
| head（成功） | ![](local/pass-desktop-chromium.jpg) | ![](local/pass-mobile-webkit.jpg) |
| 変異（失敗） | ![](local/mutation-desktop-chromium.jpg) | ![](local/mutation-mobile-webkit.jpg) |

ログは [local-final-head.log](logs/local-final-head.log)、[local-mutation.log](logs/local-mutation.log)、各 report。変異時の `doctor` は `modified-inputs` を返し、変更したファイルを `builtWithChanges` に挙げた。

## skill の修正：ビルドの来歴

修正前（`a052235`）は、未追跡の `public/verify-luster-build-provenance.txt` を置いて `up` すると、Worker がそのファイルを配信しているのに `doctor` が `ok: true`、`builtFromHead: true` を返した。[記録](logs/provenance-before-a052235.log)

修正後（`4530c20`）は、`bun run build` が読む入力をすべて照合する。対象は `src/`・`worker/`・`public/`・`scripts/`、ルートのビルド設定、`.env*`・`.dev.vars*` で、未追跡・無視中のファイルも含む。同じ手順で次の結果になった。[記録](logs/provenance-after-4530c20.log)

| 手順 | `checks.build` | `ok` |
| --- | --- | --- |
| 未追跡の public ファイルを置いてビルド（同じ再現） | `modified-inputs`（`?? public/verify-luster-build-provenance.txt`） | false |
| HEAD のままビルド | `clean-head` | true |
| ビルド後に public ファイルを追加、削除 | `stale` → `clean-head` | false → true |
| `vite.config.ts` を編集してビルド | `modified-inputs`（` M vite.config.ts`） | false |
| 無視される `.env.local` を置いてビルド | `modified-inputs`（`!! .env.local`） | false |
| `bun run build` の成果物を `up --no-build` で使う | `unstamped` | false |

`down` の後、ポート 5180 は空き、`.local/verify-luster-web` は消え、証跡は `shots/verify-luster-web/` に残った。`bun run check` は成功（単体94件）。

## 固定プレビュー

https://14fd1798-luster-lus69-preview.yamadaasuma.workers.dev （Worker version `14fd1798-f2b4-4fde-879b-f833841fd412`、tag は上記 head、専用 D1、ルート・cron・secret なし）

経路試験4件を両エンジンで実行し、すべて成功した。5画面を PC 1440（Chromium）とスマホ 390（WebKit）で開いた。10件とも最終 URL はプレビューのオリジンのままで、console の warning/error、pageerror、同一オリジンの 4xx/5xx はいずれも0件だった。[preview.log](logs/preview.log)

| 画面 | PC 1440 | スマホ 390 |
| --- | --- | --- |
| トップ | ![](preview/top-lang-en-1440.jpg) | ![](preview/top-lang-en-390.jpg) |
| Market | ![](preview/market-lang-en-1440.jpg) | ![](preview/market-lang-en-390.jpg) |
| コイン #62 | ![](preview/top-coin-62-lang-en-1440.jpg) | ![](preview/top-coin-62-lang-en-390.jpg) |
| Profile | ![](preview/profile-lang-en-1440.jpg) | ![](preview/profile-lang-en-390.jpg) |
| 売買デモ | ![](preview/trade-demo-lang-en-1440.jpg) | ![](preview/trade-demo-lang-en-390.jpg) |
| 押下中の在庫応答後 | ![](preview/draw-first-press-desktop-chromium.jpg) | ![](preview/draw-first-press-mobile-webkit.jpg) |
