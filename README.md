# LUS-84 抽選画面の簡素化（オーナー指摘 9 件と追加 4 件）の証跡

PR head は `0fb7116cd0baa9717e8612a1074e49b2036b0abf`。下の 2 つのプレビューはこの SHA の版。パック名の画像は c227f10 と 0fb7116 のプレビューで撮影し、それ以外の画像は `63d4a2d` で撮影した（その後の変更はパック名、ティッカーの aria-hidden、DESIGN.md のリンクだけ）。

- 通常版のプレビュー：https://5ac3ef6f-luster-lus69-preview.yamadaasuma.workers.dev/
- Design review のプレビュー（13 状態と「ログイン前 → Draw now」「長い残高」）：https://5f92ec76-luster-lus69-preview.yamadaasuma.workers.dev/design-review
- 変更前：本番 https://testnet.luster.finance/ と、PR #38 の Design review https://174044d7-luster-lus69-preview.yamadaasuma.workers.dev/design-review

撮影は Playwright の Chromium（ヘッドレス）。PC は 1440×900、スマホは 390×844（iPhone 14 のエミュレーション）と 390×700。各画面で URL がプレビューのドメインのままであること、console のエラーが 0 件であることを確認した。B の撮影だけは画像の取得を意図的に失敗させたため、その 1 件の失敗が console に出る。

プレビューの D1 には抽選の記録がないため、通常版の最近の抽選は「No pulls yet」になる。ティッカーは Design review の 3 件の記録で撮影した。

## オーナーの 9 件

### 1. 「index delayed不要」

パネル下の「Index delayed, read 6 h ago」（赤）と、Market の「Updated / Index delayed」「Last indexed odds」を消した。Market のカードは「Draw odds: 1/97」をそのまま出す。

![PC トップ](pc-top.webp)
![スマホ トップ](m-top.webp)
![Market の見出し](pc-market-head.webp)
![Market のカード](pc-market-card.webp)

### 2. 言語の切り替え

PC は地球のボタンの下に 4 言語だけのメニュー（行 40px、右端をボタンにそろえる）。スマホはメニューの「地球 + English」の行から、その場に 4 言語（行 48px）を開く。通貨と Analytics の欄はない。

![PC 言語メニュー](pc-language.webp)
![スマホ メニュー](m-menu.webp)
![スマホ 言語](m-language.webp)

### 3. GA のオプトインをなくす

フッターの「Analytics: Off」と設定の On/Off を消し、ページの表示ごとに計測フレームを読み込む。

![PC フッター](pc-footer.webp)
![スマホ フッター](m-footer.webp)

### 4. 「Draw now」のまま、未ログインなら Privy を開く

サインイン前に Draw now を押すと、案内を挟まずに Privy のサインインが開く。スマホの固定バー、コインの画面、Market も「Draw now」。

![PC 未ログインで Draw now](pc-draw-signed-out.webp)
![スマホ 未ログインで Draw now](m-draw-signed-out.webp)
![スマホ 固定バー](m-drawbar.webp)
![PC コインの画面](pc-coin.webp)
![スマホ コインの画面](m-coin.webp)
![PC Market](pc-market.webp)
![スマホ Market](m-market.webp)

### 5〜8. ボタンの価格、Free の切り替え、打ち消しの価格、Sign in

ボタンは「Draw now」とコインのアイコンだけ。「Free on Devnet」の切り替えとチケットの価格は消した。PER DRAW は ~~$3.10~~ $0。ヘッダーの Sign in は墨色の塗り。上の「PC トップ」「スマホ トップ」と 390×700 を参照。

![スマホ 390×700](m700-top.webp)

### 9. 最近の抽選のティッカー

右から左へ約 40px/秒で流れ続け、先頭のカードが出たら同じ幅だけ戻すので位置は飛ばない。カードは文字の幅に合わせ、名前と番号（Dragon Rider #62）を省略しない。2 周目以降の同じカードも押すと同じコインを開く。同じカードには aria-hidden="true" と tabindex=-1 を付け、Chromium の accessibility tree でも 3 件の抽選は 3 つのボタンと 3 つの Tab 位置だけになる（9 枚表示時に確認）。

![PC ティッカー](pc-ticker.gif)
![スマホ ティッカー](m-ticker.gif)

## パック名を Luster Coin Pack に

「Demo Editionていうのやめて、もっとrealなやつにしてください」。パネルの見出し、スマホの固定バー、Market のパック、コインの画面を 1 つの定数で揃え、全言語で同じ表記にした。360・390・1440 のどれでも見出しと固定バーは 1 行に収まる。コレクション名などデータの識別子は変えていない。

![PC パネル](pc-name-panel.webp)
![スマホ 390 パネル](m390-name-panel.webp)
![スマホ 390 固定バー](m390-name-bar.webp)
![スマホ 360 固定バー](m360-name-bar.webp)
![PC Market](pc-name-market.webp)
![スマホ Market](m390-name-market.webp)
![PC コインの画面](pc-name-coin.webp)

## オーナーの追加 2 件とデザインの差し戻し

### 案内（How Luster works）と抽選の仕組み（盾のボタン）を消し、期待値のラベルを EV に

「how luster worksも不要」「抽選の仕組みも不要」「期待値だったらEVにして」。パネルの操作は Draw now だけになる。EV は全言語で同じ表示で、読み上げは各言語の「期待値」。

![PC パネル](pc-machine.webp)
![スマホ パネル](m-machine.webp)

### スマホの最下部でフッターが固定バーに隠れない

ページの最後に固定バーの高さぶんの余白を入れた。最下部までスクロールすると、注意書きと © がバーの上に出る。

![スマホ 最下部](m-footer-bottom.webp)

## 追加の 4 件（Design review）

### A. ヘッダーの残高を小数 4 桁に

![PC ヘッダー](pc-a-header.webp)
![スマホ ヘッダー](m-a-header.webp)

### B. Profile の抽選の行でサムネイルの場所を確保する

画像が届くまで同じ大きさの円のプレースホルダーを出し、画像は遅延読み込みをやめた。撮影では画像の取得を失敗させて読み込み中の状態を残した。

![PC Profile の行](pc-b-thumb.webp)
![スマホ Profile の行](m-b-thumb.webp)

### C. 処理中はボタンの中だけで示す

承認待ち・キュー待ちの間もパックの画像とパネルの大きさは変わらない（パックの箱は PC 338×428、スマホ 328×198 のまま）。

![PC 処理中](pc-c-pending.webp)
![スマホ 処理中](m844-c-pending.webp)

### D. Proof からインデックス待ちの文言を除く

「Waiting for the index」の行と、追いつく前の「100 before → … now」を出さない。

![PC Proof](pc-d-proof.webp)
![スマホ Proof](m-d-proof.webp)

## 未ログインから結果まで（Design review）

Design review では Privy の代わりに模擬ウォレットが即時にサインインし、そのまま承認・キュー・開封動画・結果へ進む。本物の Privy は上の 4 の画像のとおり通常版で開くことを確認した。

![PC の流れ](pc-guest-flow.webp)
![スマホ 844 の流れ](m844-guest-flow.webp)
![スマホ 700 の流れ](m700-guest-flow.webp)
![PC その他の状態](pc-states.webp)
![スマホ その他の状態](m844-states.webp)
