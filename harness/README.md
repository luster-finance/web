# 計測器とデータ

Playwright 1.65.2 / Chromium 159.0.8154.6 / WebKit 27.2。測定スクリプトの絶対 import はこの作業環境の既存 playwright と sharp を指す。再現先では同じパッケージへのパスを指定する。新規インストール・セットアップは実行していない。

- public-baseline.mjs は Item 516 e9011 の paired-final.mjs を基に、現行 Worker 版 e5553b18 と600msの実行時を確認し、制限なし条件を追加した。単独基準は BASELINE_ONLY=1 node public-baseline.mjs record OUTPUT.json。
- paired-host.mjs と trusted.mjs は同じブラウザーオリジン 127.0.0.1:15329 の GET/HEAD を旧固定フィクスチャ183c7076または404d50c1へ転送する。両ブラウザーコンテキストのルーティング・キャッシュ動作は同じで、サーバーからのHTML/CSS/JSには変更を加えない。レート制限は CDP で適用。版ごとに /__pr-preview とCSSアセットを確認する。実 testnet とは、特に支払い/ウォレット・データ用バインディングが異なる。操作後のリクエストは個票の requests に種別とURLを残す。
- official-host.mjs と official-trusted-core.mjs は同じ手順でPR番号確定後の94cd0d59へ接続する。ポートは15330。両候補の配信SHAおよびHTML参照CSS/JS 23個のバイト一致を別途検証。node official-host.mjs を起動し、ONE=150 node official-trusted-core.mjs record OUTPUT.json などで実行。record を clean にすると録画なし対照。TRACE=1 は別試行の Chrome trace を同じディレクトリに保存。
- 初回の表示判定は、trusted pointerdown から選択タブ枠または本文の対象画素が変化した最初のCDP収録フレームまで。旧本文の計算スタイルの変化、タブDOM変更、本文確定、新本文初収録は別列。録画では、見出しに色マーカーを重ね、本文確定マーカーと両方が同時に見えたフレームで確定新本文を識別する。
- 3回の先読み操作を除き条件ごとに30件すべてを集計する。各版ごとに Gacha→Market→Profile→Gacha を10周。版の先後は操作ごとに交替する。無制限はCPU1倍、RTT150/400msはCPU4倍・下り15Mbit/s・上り7.5Mbit/s。操作間隔は1.2秒以上、個票の epoch は端末時刻のミリ秒。表はnearest-rankのp95。未測定値はn/a。
- 録画ありの全個票にはフレーム時刻、小領域の代表画素、画素差・枠選択の判定値を保存。最初の3件は i<0。除外したウォームアップもJSONから確認できる。summary.py の missing は「指標に値がない件数」で、録画なしの画素および旧本文計算値にも適用する。
