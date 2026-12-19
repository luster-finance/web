# CIと同じ順での built Worker 比較

公開版の基準 62b403dec50332370aacaf2511e1109d83471b53 と候補 3577cf983f0ba55d9a3f1fb4630a48912b615cec のソースを各々展開し、通常の本番ビルドで生成したWorkerを使用。各版別のコンテナーで Node 24.22.3、Bun 1.4.4、Ubuntu 26.04.1 x86_64、Playwright 1.65.2、Chromium 159.0.8154.6、127.0.0.1:5179を使用した。既存のLinuxイメージの依存と両コミットのbun.lockは同じSHA-256（9ac22bd3ba208bc2040bf239b6055cbb5dcb77a422b3905c6d64a5eea64aece6）。GitHub CIはホストされたLinux x64、こちらはApple Silicon上でのx86_64実行。CPUと共有ホスト負荷、GitHub固有のランナー条件は再現していない。

各版でリポジトリの test:e2e に含まれる139件を元の順序・1ワーカーで1回実行。対象は routes.spec.ts の 390×844、RTT150ms・CPU4倍の「/?coin=62 loads without layout shift on a phone」。追加したオプションは同じワーカー数の明示とJSON・行形式レポート、成果物の出力先。

| 版 | 成功 | 失敗 | 対象外 | 再試行成功 | 対象テストのCLS |
| --- | ---: | ---: | ---: | ---: | --- |
| base | 118 | 0 | 21 | 0 | 0.0000 (expected) |
| candidate | 118 | 0 | 21 | 0 | 0.0000 (expected) |

JSONはPlaywrightの元の報告、TSVはケースごとの結果、.logは実行ログ、.exitはプロセス終了コード。両版とも失敗0件でretain-on-failureのトレースは発生していない。スキップはdesign-review専用の20件とローカルAnalyticsタグが必要な1件。計器付き試行で失敗した3件のトレースは [raw](../raw/) にある。
