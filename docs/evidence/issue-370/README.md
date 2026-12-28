# Issue #370 — Devnet SOLを用意して抽選に戻る

ローカルの隔離Workersに固定データを入れ、Chromium 161.0.8219.4で操作。PCは1440×900、SPは390×844。変更前は`607cdc20b734b1c70375345d3e1d8a4fbb42aaab`、変更後は`16f647444c2b80c0272e2b6185ca1bc67cb04a12`。上流のmainを確認してから比較した。

| 入口             | 変更前                              | 変更後                                   |
| ---------------- | ----------------------------------- | ---------------------------------------- |
| メニュー、1440px | [入金シート](before-menu-1440.webp) | [受取先と手動送金](after-menu-1440.webp) |
| Draw、1440px     | [残高不足](before-draw-1440.webp)   | [不足額と元の操作](after-draw-1440.webp) |
| メニュー、390px  | [入金シート](before-menu-390.webp)  | [受取先と手動送金](after-menu-390.webp)  |
| Draw、390px      | [残高不足](before-draw-390.webp)    | [不足額と元の操作](after-draw-390.webp)  |

## URLと操作

変更前は`http://127.0.0.1:25507`、変更後は`http://127.0.0.1:20384`。両幅とも`/?purchase=ready&balance=empty&login=email&lang=ja`から開始。ローカルサーバーは採取後に終了した。[本文・URL・Console・操作ログ](browser.json)

1. メニューから開いて閉じると、元のアバターにフォーカスが戻る。
2. Drawから開くと、0 SOLに対する不足額の0.0035 SOLが出る。メニューから開いたときは不足額が出ない。
3. Faucet案内から同じ受取先をコピーして別タブを開く。固定応答へのGETは両幅で各1回。[390pxのFaucet案内](after-faucet-390.webp)
4. 残高が0.001 SOLに増えても必要額未達を表示。Enterで閉じるとDrawにフォーカスが戻り、署名回数は0。画面内の戻るボタンは確認前後とも同じ座標。

両幅で`/`、`/market`、`/coins/52`、`/profile`、`/trade-demo`、`/purchase-review`が200を返し、本文の見出しを確認した。同一オリジンの4xx/5xx、ページエラー、外部への通信、取引のPOSTはいずれも0。旧版でも発生するコイン画像の未使用preload警告を記録した。

## レイアウト

キャッシュ無効、Slow 4G、390pxでは4倍CPU制限を適用。Gachaの読込みと両入口の操作を計測した。残高更新時に観測された変動は残高数値の幅のみで、操作要素の移動は0件。描画は録画からffmpegで切り出したフレームを比較した。`browser.json`に変動の時刻、要素、矩形を収録した。

## 検証記録

`bun run check`は1,175件通過。`bun run deploy:dry`で本番用のバンドルを作り、`verify-luster-web`経由の`bun run start`で隔離プレビューを起動した。自分で起動したWorkersを止め、各ポートの解放を確認した。固定プレビューでは発行後にhead SHAと`/__pr-preview`を照合する。実機のウォレットと公開Devnetでの送金は未確認。[判断と根拠のTSV](decisions.tsv)
