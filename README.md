# LUS-121　WebKit の入場終了の検証

PR #69 の 6fb12f48f827ae0db0a79ddda40e67e11cb42621。アプリのソースと設定は Design 承認版 d7f7a3d と同一です。掲載画像はすべてサインアウトした固定プレビューです。

- preview-smoke.json は PC1440 と SP390 の Chromium・WebKit 各9操作の本文、URL、エラー、ブラウザー版を記録しています。
- diag.json は承認版の本番モード生成物に対する Linux WebKit の診断20操作です。snapshot は従来の検査で最後に記録されていたフレーム、original-stop は従来の検査を終える瞬間にその場で読み直した計算値です。luster-route は本文確定、animationend は入場終了、post-end-frame はその後の描画機会での採取です。時刻は各ページの performance.now() のミリ秒です。
- release-diag.json は公開版 e06313c の同じ診断で採取できた14操作です。別の実行でデスクトップ WebKit の再訪時にブラウザープロセスが終了し、その試行から取得できなかった操作は含めていません。
- markers.json は固定URLと PR 別名の SHA・Cloudflare version です。
