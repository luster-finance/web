# LUS-128 · 公開 v65 との比較

比較元は公開 testnet の 013949c77ea95e5bc37c677f1f7634ca5c357c74、Worker v65 8f66bde9-c9f6-403c-bd25-b0445f78fba4（比較時100%）。候補は PR #72 の 0527a69a9e23f1fa3f0e46c899870e7ee52fd711、固定 Worker cb9965f8-8483-476a-a984-0e4f311c5a85。両親を保持した通常の merge 後も、共有リリースに対する機能差分は4ファイル、patch-id b341a76394f040b16871d5c1b0e47d2d744fb327で以前と一致。候補の固定URLとpr-72別名は同じSHA・Worker IDを返した。

[比較画像・動画](comparison/) の左はv65実配信、右は候補の隔離プレビュー。PC1440×900・SP390×844のChromium/WebKitでMarket→Profile→Gachaを操作し、動画は各押下のマーカー画素で同期した。静止画はMarket入場100ms。公開の在庫・ウォレット設定と隔離プレビューのフィクスチャ・署名無効設定は異なる。どの操作も未ログインで実施した。公開版への抽選・売買操作は行っていない。

[計測器](harness/)・[機能差分・環境・実行証跡](verification/)・[再採時の個票とトレース](raw/)。実機iPhoneは未確認。

[新headの実タップ測定](performance.md)は各版各条件30件、録画あり・なしを交互に採時。公開版のCloudflareビーコンをGET/HEAD限定の比較器が拒否して記録した400は、直接接続時の画面エラーと別記した。計測時間は12:16:43〜12:26:17 JST、診断まで含むホストの解放は12:27:23 JST。[配信アセットのローカル予行](verification/rollout.md)。

[全環境の検証TSV](verification/gates.tsv)。同じheadのGitHub総合checkはこの証跡保全時に実行中、レビュー未解決0。こちらのWebKit PC収録で3遷移のconsole errorとpageerrorは0。[Tech Leadの独立確認](https://github.com/luster-finance/web/pull/72#pullrequestreview-6421288469)は4環境48項目成功、通常操作でのconsole・pageerror・requestfailedは0。直リンク表示直後にテストから次文書へ移動する診断だけ、WebKit PCで基準・候補ともJSキャンセル2件と先読みエラー3件が発生した。
