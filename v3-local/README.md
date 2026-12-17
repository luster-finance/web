# Design v3 の計測

SP390×844、Chromium 159.0.8154.6。同じMacの新規コンテキストで順序を入れ替えながら、各リンクを1回ずつ暖機してから30操作、1200ms間隔。v2は固定Worker 11f80e54（2edddecf2736bfa39625f81333da7a5737f849f1）。v3は同じPR-previewモードのローカル試作で、製品head c234957には含まれない。

|条件|版|スタイル n|検出 p95 ms|旧スタイル初変化 p95 ms|クリック同期 p95 ms|画素 n|旧画素初変化 p95 ms|未計測 スタイル/画素|誤遷移・文書/RSC/Privy・CLS・エラー（スタイル試行）|
|---|---|---:|---:|---:|---:|---:|---:|---|---|
|制限なし|v2|30|52.5|65.6|7.3|30|80.2|0/0|0・0/0/0・0・0|
|制限なし|v3|30|17.8|39.8|6.7|30|77.2|0/0|0・0/0/0・0・0|
|RTT150＋CPU4倍|v2|30|112.1|148.3|15.2|30|262.2|0/0|0・0/0/0・0・0|
|RTT150＋CPU4倍|v3|30|38.6|104.1|13.2|30|205.6|0/0|0・0/0/0・0・0|
|RTT400＋CPU4倍|v2|30|110.4|139.3|15.1|30|341.2|0/0|0・0/0/0・0・0|
|RTT400＋CPU4倍|v3|30|39.9|100.7|15.8|30|234.2|0/0|0・0/0/0・0・0|

合否はタップ直前から、表示中の旧本文のopacityが1未満かblurが正になった最初のrAFまでのp95で判定する。アニメーションが列挙できた時刻は別の列に示した。画素試行はCDP PNGスクリーンキャストを使い、旧本文に付けた黒い小領域の3×3画素を読む。押す前の黒を確認し、元の画素から最初に1階調以上変化した取得フレームの時刻を記録した。画素試行は採取負荷と間引きの影響を受ける。スタイル試行中に画面の録画・画素取りをしていない。

## 行き先別のスタイル変化（p95 ms）

|負荷|版|Market|Profile|Gacha|
|---|---|---:|---:|---:|
|0|v2|67.0|55.8|55.1|
|0|v3|33.3|26.8|41.7|
|150|v2|128.8|77.5|151.2|
|150|v3|102.9|39.0|115.4|
|400|v2|129.8|86.6|147.9|
|400|v3|94.8|31.6|108.3|

画像リクエスト、初回、各操作の行き先・フォーカス、CLS、コンソール・ページエラー、ホスト負荷は各JSON行に収録。画像リクエストには通常の行き先が描画に使用した画像も含まれる。


## 初期の旧本文と画像通信

同一タブ操作の押下直前と、表示専用DOMの不透明度1・ぼかし0の実画面を左右に示した。見出しの文字の矩形は3ページとも位置・幅・高さの差0px。ヘッダー、ナビの矩形の差も0px。旧表示にリンク、入力、ID、name、フォーカス可能要素、video・iframe・canvasは0。Gachaの動画はposterなしのため下地色になった。ティッカーがtranslateX −22.67pxまで移動したフレームで8つのテキストを照合し、旧表示の水平差は最大0.010px、垂直差は最大1pxだった。[横並びの実画面](visual/side-by-side.png)・[ページ別の矩形](visual/rc7-visual.json)・[ティッカー](visual/rc7-ticker.json)

画素を取得しない正式なスタイル試行では、両版とも暖機後の画像要求は全条件0。PNGを別採取するとRTT150＋CPU4倍でv2は100、v3は131の画像requestイベントがあり、v3のMarket→Profileでは旧表示に再設定したURLが要求された。同じ記録条件で6操作ずつ追加照合すると、2回のProfile到着でv2は0、v3では各回 coin 1件とpack 1件。coin画像はディスクキャッシュから転送0バイト。packの追加照合では Network.responseReceivedExtraInfo がHTTP 304、responseReceivedが合成200、実際の転送170バイト、キャッシュ本体51,096バイト、Cache-Control は public, max-age=0, must-revalidate。作成済みimgのcurrentSrcを別のimgへ付けても追加通信0を保証できなかった。[記録中のCDPリクエスト](timing/rc7-cache-pixels.json)・[スタイル試行の対照](timing/rc7-cache-style.json)・[ネットワーク上のHTTP status](timing/rc7-cache-http.json)

## 旧アニメーションの検出後に発生した処理

RTT400＋CPU4倍の代表的なProfile→Gacha操作では、表示専用DOMが3.0msで追加され、33.8msでルーターが本文を確定した。37.3msのrAFでは旧側は pending、currentTime=0、opacity=1。スタイル再計算10.4ms、グリッドのレイアウト40.3ms、PrePaint 3.3ms、Paint 5.0msが続いた。105.7msのrAFでも旧側はpendingで、110.0msにreadyおよび初変化を観測した。軽いMarket→Profileは、同じ試行で本文の確定32.9ms、初変化47.1msだった。[フレームとタスクの一覧](timing/rc7-timeline-cost.json)・[通常のChromeトレース](timing/rc7-trace-default.json.gz)

一箇所だけ比較した。旧側のAnimation.startTimeに、旧表示を追加した時点のperformance.now()を指定し、過去の時刻への遡及を避けた。Profile→Gacha3操作でreadyは5.6〜6.4msへ移ったが、旧スタイルの初変化は69.6／67.7／67.5ms。最初のスタイル再計算とレイアウトを通過してからフレームが描画されるため、最初のDrawAndSwapは64.0〜66.0ms。これは要因診断の3操作で、正式なp95の代用ではない。入力受付・履歴・先読みを維持してpending解除だけを早めても50msに届かなかった。[対照のChromeトレース](timing/rc7-trace-attached.json.gz)・[再現コード](reproduction/rc7-timeline.mjs)

いずれもローカル比較で速度・追加通信の両方が不合格だった。4環境の採用判定と新しい固定プレビューは保留した。iPhone Safariの実機検証は未確認。製品ブランチには計測コード・試作・画像の高さ見積もりを含めていない。

ガチャの画面外画像枠だけを省いた製品ビルドの比較でも、旧本文の初変化は12組中9組で遅くなり、画面外画像枠とWebKitの復元座標に差が出た。[ガチャの初回描画・20条件の操作](gacha/README.md)

WebKitのBackは c234957 のMac・pinned Linuxとも8回連続合格。ローカルLinuxでの9件の再訪・詳細・Profile回帰は8件合格、デスクトップWebKit再訪はTarget crashed。個別再試行もTarget page/context/browser closedで終わった。CIで先に見つかったBack後の見出し不一致とは別の症状で、ブラウザ終了の原因は特定できていない。同一SHAのGitHub必須CIのVerify built Worker routesは成功した。[ローカル回帰の原文](webkit/rc6-post-regression.log)・[個別再試行と8回連続の原文](webkit/rc7-linux-retry.log)・[必須CI](https://github.com/luster-finance/web/actions/runs/50025360934)
