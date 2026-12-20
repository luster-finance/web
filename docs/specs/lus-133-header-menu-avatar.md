# LUS-133 左端のメニューと Jazzicon のアバター（デザインモック）

[LUS-133](https://linear.app/luster-finance/issue/LUS-133) のモック。LUS-131 で公開したヘッダーをもとに、言語の切り替えを左端のメニューへ移し、アカウントの入口をウォレットのアドレスから描く Jazzicon に替える。アバターはオーナーの判断（「普通にjazziconでいいかも」）で、MetaMask と同じ標準の Jazzicon にした。前の版で比べた A/B/C の 3 案はやめた。このブランチのコードは見た目を確かめるための試作で、Tech Lead が本実装で作り直す前提にしている。

画像は [docs/evidence/LUS-133](../evidence/LUS-133/)、撮影と合成のスクリプトは [scripts/lus-133-mock](../../scripts/lus-133-mock/) にある。元の撮影画像（`raw/`）はリポジトリに入れていない。作り直す手順は次のとおり。

1. このブランチで design-review ビルドを起動する：`CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH=scripts/design-review/wrangler.pack.jsonc bunx vite dev --mode design-review --port 5191`
2. 変更前の release（`ec892c2`）を別の worktree に出して `bun install` し、同じコマンドを `--port 5192` で起動する。
3. このブランチで `LOCAL=http://localhost:5192 bun run scripts/lus-133-mock/before.ts`、`bun run scripts/lus-133-mock/after.ts`、`bun run scripts/lus-133-mock/avatar-sheet.ts`、`bun run scripts/lus-133-mock/compose.ts` の順に実行する。

| 画像                                                                                                                              | 中身                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [01-header-pc-before-after.png](../evidence/LUS-133/01-header-pc-before-after.png)                                                | PC 1440 の変更前・変更後（未ログイン、ログイン済み、ウォレットなし）                               |
| [02-header-sp-before-after.png](../evidence/LUS-133/02-header-sp-before-after.png)                                                | SP 390 の同じ比較                                                                                  |
| [03-menu-pc.png](../evidence/LUS-133/03-menu-pc.png)・[04-menu-sp.png](../evidence/LUS-133/04-menu-sp.png)                        | 左端のメニューを開いた状態、言語を展開した状態、日本語を選んで再読み込みした後                     |
| [05-avatar-in-header.png](../evidence/LUS-133/05-avatar-in-header.png)                                                            | ヘッダー（40px）とアカウントメニュー・シート（32px）の中の Jazzicon                                |
| [06-webkit-vs-chromium.png](../evidence/LUS-133/06-webkit-vs-chromium.png)                                                        | 同じ状態の Chromium と WebKit                                                                      |
| [avatar-sheet-chromium.png](../evidence/LUS-133/avatar-sheet-chromium.png)・[webkit](../evidence/LUS-133/avatar-sheet-webkit.png) | 6 つのアドレスの Jazzicon を 24・32・40px と 2 倍で、ロゴと並べたもの。右端は同じアドレスの 2 回目 |

## 調査の結果

- ヘッダーは [src/site.tsx](../../src/site.tsx)。左端はホームへのリンク（PC は `lockup-ink.svg`、820px 以下は `mark-ink.svg`）だけで、**ログイン前後とも PC・SP とも、左端から開くメニューはない**。右端に地球のボタン（[src/i18n/switcher.tsx](../../src/i18n/switcher.tsx) の `Switcher`）とアカウント（[src/account-menu.ts](../../src/account-menu.ts)）が並ぶ。
- 言語の保持は 3 段構え。`?lang=` が最優先、次に Cookie `luster_locale`（1 年、`SameSite=Lax`、https では `Secure`）、最後に `Accept-Language`（[src/i18n/preferences.ts](../../src/i18n/preferences.ts)）。選ぶと URL の `lang` を書き換え、`html[lang]`、表示通貨、title・canonical・OGP をその場で差し替える。localStorage は使わない。
- 変更前のアカウントの入口は 40px の `primary`（墨 #16140F）の丸に、`mark-ink.svg` を `luster-highlight` の色でマスクしたもの。**ロゴのコインマークそのもの**なので、SP ではヘッダーの左右両端に同じコインが並ぶ（[02-header-sp-before-after.png](../evidence/LUS-133/02-header-sp-before-after.png) の 3 枚目）。

## メニュー

「左端のメニュー」は今の画面に対応する部品がないため、次のように置いた。

- ヘッダーの左端、ロゴの左に 40×40 のメニューボタン（三本線のアイコン）を置く。PC も SP も同じ位置にする。
- ロゴをメニューの入口にする案は採らない。ロゴがホームへのリンクであることは広く知られた約束事で、押すとメニューが開くと戸惑うため。

### 構成

```
[≡] Luster   Gacha  Market  Profile                     [アバター]
 └ メニュー（role=menu）
    ├ [地球] English  [⌄]     ← 押すと下に展開（aria-expanded）
    └ 言語（role=group）
       ├ English   ✓          ← role=menuitemradio、今の言語に aria-checked
       ├ 日本語
       ├ 简体中文
       └ 한국어
```

- 開いた直後は「地球＋今の言語」の 1 行だけを見せ、押すとその場に 4 言語を開く。DESIGN.md の言語のメニューのルール 4 にある SP の「地球 + 今の言語」の行と同じ形にした。
- 言語は各言語の表記で並べ、今の言語にチェックを付ける。「EN/JA」のような文字のボタンにはしない。
- メニューには今のところ言語しか置かない。ほかの項目（ヘルプなど）は今回は足さない。

### 寸法

| 部品             | PC（768px 以上）                                                    | SP（767px 以下）                              |
| ---------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| メニューボタン   | 40×40、`surface` の面、`outline` の枠、開いている間は枠を `primary` | 同じ                                          |
| ボタンとロゴの間 | 12px                                                                | 8px（640〜767px と 639px 以下のどちらも 8px） |
| パネル           | 幅 240px、左端をボタンにそろえて 8px 下、角丸 12px、`--shadow`      | 639px 以下は幅 `min(280px, 100vw − 32px)`     |
| 言語の行         | 高さ 44px                                                           | 639px 以下は 48px                             |
| 4 言語の行       | 高さ 40px、文字の頭を「English」の頭にそろえる（左 42px）           | 639px 以下は 48px                             |

ボタンとロゴの間は、前の版では SP で 0px、640〜767px で −4px（重なり）だった。bar の `gap`（768px 以上 20px、640〜767px 4px、639px 以下 8px）をメニューの `margin-inline-end` で打ち消して、上の値にそろえた。実測は 390px と 700px で 8px、1440px で 12px。マークの画像は内側に余白があるので、見た目の間隔は 8px より少し広い。

動きは既存の言語のメニューと同じで、開くとき 150ms、閉じるとき 120ms、`--ease-out`、`scale(.96)` から。`transform-origin` は左上（ボタンの位置）にする。シェブロンは 150ms で 180° 回す。

### フォーカスと aria

- メニューボタン：`aria-label` は「Menu」（各言語の訳は既存の `Menu`）。`aria-haspopup="menu"`、`aria-expanded`、`aria-controls="site-menu-panel"`。
- 言語の行：`role="menuitem"`、`aria-expanded`、`aria-controls`。読み上げ名は「Language: English」。
- キーボード：Enter・Space・↓ で開き、言語の行にフォーカスする。→ で展開、← で畳んで言語の行に戻る。↑↓・Home・End で見えている行を移動する。Escape で閉じてボタンにフォーカスを戻す。言語を選ぶと閉じてボタンにフォーカスを戻す。
- 外側を押すと閉じる（トーストの上は除く）。メニューが開いている間は、トーストをメニューの下へ移す（既存の `luster-header-menu` の仕組みに `.site-menu-panel[data-open]` を加えた）。
- アバターは飾りとして `aria-hidden="true"` にする。アカウントのボタンの読み上げ名は今までどおり「Account」。

Chromium と WebKit の PC・SP の 4 条件で、上のキーボード操作と言語の保持を確かめた（[checks.json](../evidence/LUS-133/checks.json)）。ページのエラーは 0 件だった。

### 保持の動作

変えていない。選んだ言語は今までと同じ Cookie と URL の `lang` に書き、表示通貨は言語で決まる。日本語を選んでから `?lang` なしで開き直すと、`lang=ja`、通貨 JPY、メニューの読み上げ名「メニュー」で表示された（4 条件とも）。

## アバター（Jazzicon）

### パッケージ

[`@metamask/jazzicon`](https://github.com/MetaMask/jazzicon) 2.0.0 を使う。

- 選んだ理由：MetaMask が自分で公開しているもので、MetaMask の画面と同じ見た目になる。MetaMask の design system（`@metamask/design-system-react` の `Jazzicon`）も中でこのパッケージを使っている。React の移植（`react-jazzicon`、2022 年から更新なし）や、SVG の文字列を返す移植（`@raugfer/jazzicon`、同じく 2022 年から更新なし）は、作者が MetaMask ではなく、seed が ETH のアドレス前提なので採らなかった。
- ライセンス：ISC。依存は `mersenne-twister` 1.1.0（MIT）と `color` 0.11.4（MIT、さらに `color-convert`・`color-string`・`color-name`・`clone`、すべて MIT）。
- 大きさ：このパッケージだけを `bun build --minify --target browser` でまとめると 33.6KB、gzip で 9.9KB（測定値）。大半は古い `color` 0.11 で、色相を回すためだけに使われている。
- 出力：`jazzicon(直径, seed)` が、直径の大きさの丸い `div`（`background` に地の色）と、その中の `svg`（3 枚の回転した四角）を返す。DOM を使うのでブラウザの中でしか呼べない。
- 色は標準の 10 色（teal、bright orange、dark teal、orangered、magenta、raspberry、goldenrod、lightning blue、sail blue、gold）を、アドレスごとに ±15° 色相を回して使う。ブランドの色には塗り替えない。

### seed の決め方

```
Solana のアドレス（base58 文字列）
  → NFKC で正規化し、小文字にする
  → UTF-8 のバイト列にする（例：44 文字のアドレスなら 44 バイト）
  → そのバイト列を Mersenne Twister の init_by_array に渡す（jazzicon に配列のまま渡す）
```

- これは MetaMask が Solana などの ETH 以外のアドレスに使っている決め方と同じ（[`generateSeedNonEthereum`](https://github.com/MetaMask/metamask-design-system/blob/382fb95/packages/design-system-shared/src/utils/caip-address.ts)、`stringToBytes` は `TextEncoder` の `encode`）。同じ Solana のアカウントなら、MetaMask と Luster で同じ絵になるはず。ただし実際の MetaMask の画面で比べてはいない（未確認）。
- 依頼では 32bit の数を作る案（FNV-1a や公開鍵の先頭 4 バイト）が挙がっていたが、MetaMask と同じ絵にそろう利点を取ってこちらにした。32bit にまとめるより情報を捨てないので、絵が重なる確率も低い。
- 小文字にするので、大文字と小文字だけが違う 2 つのアドレスは同じ絵になる。base58 のアドレスでそうなる組はまず起きないうえ、MetaMask と同じ挙動なのでそのままにした。
- ETH のアドレス（`0x` で始まる）は Luster では使わないので扱っていない。
- 実装は [src/avatar.ts](../../src/avatar.ts) の `jazziconSeed(address)` と `avatarIcon(address, size)`。入力はアドレスだけで、通信も外部のサービスも使わない。同じアドレスなら同じ SVG になり、6 つのアドレスはすべて違う絵になった（[avatar-checks.json](../evidence/LUS-133/avatar-checks.json)、Chromium と WebKit の両方。シートを描く間の外部への通信は 0 件）。

### 寸法と枠

| 場所                                      | 外形 | Jazzicon の直径 |
| ----------------------------------------- | ---- | --------------- |
| ヘッダーのアカウントボタン                | 40px | 36px            |
| アカウントメニュー・SP のシートの見出し行 | 32px | 28px            |
| 確認した最小寸法                          | 24px | 20px            |

- 外形の円に 2px の白い縁（`surface` の地に `padding: 2px`）を付け、その外に `outline`（#E3DFD4）の 1px の線を `box-shadow` で引く。縁の幅は `src/avatar.ts` の `avatarRing` と CSS の `padding` でそろえている。
- ロゴは墨一色で縁のない傾いた楕円、アバターは色の付いた正円に白い縁なので、24px でも形と色の両方で見分けられる（[avatar-sheet-chromium.png](../evidence/LUS-133/avatar-sheet-chromium.png)）。

### ログイン状態ごとの見た目

| 状態                               | 右端                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------- |
| 未ログイン（ゲスト）               | SIGN IN（96×40、枠線のボタン）。地球のボタンを消したほかは変えない        |
| ログイン済みでウォレットがまだない | 40px の丸に `secondary` の線の人のアイコン。Luster のマークは使わない     |
| ログイン済みでウォレットがある     | 40px の Jazzicon。アカウントメニュー（PC）と SP のシートの見出し行は 32px |

左端のメニューは、どの状態でも同じ形で出る。

## 本実装で Tech Lead が直すもの

### DESIGN.md（このリポジトリの [docs/DESIGN.md](../DESIGN.md)）

- 195 行目のルール 4（言語のメニュー）：「PC はヘッダーの 40×40 の地球のボタンの下に、右端をそろえて」を、「PC・SP ともヘッダー左端のメニューボタンから開き、『地球＋今の言語』の行を押すと 4 言語を開く」に書き換える。行の高さ（PC 40px・SP 48px）とチェックの付け方はそのまま。
- 279 行目：「アカウントの 40px の丸と言語の地球は PC・SP の両方に表示する」を、「左端の 40px のメニューボタンと右端のアカウントの 40px の丸を PC・SP の両方に表示する」に書き換える。
- アカウントのアバターの項を足す：`@metamask/jazzicon` の標準の色と形、seed の決め方、寸法（40・32px、白い縁 2px、`outline` 1px）、ウォレットがないときの人のアイコン。
- 色の例外を書き足す：lp の DESIGN.md は「金色が唯一のアクセント」としているが、Jazzicon はオーナーの判断で標準の多色のまま使う。アバターの中だけの例外として明記する。
- トーストの段落（276 行目）の「PC と SP の言語メニュー」を「左端のメニュー」に言い換える。

### e2e

- `.pref-trigger` を使う 8 ファイル（`auth-header`・`header`・`navigation`・`preferences`・`route-motion`・`routes`・`sort-filter`・`wallet-shell`）を、`.menu-trigger` → 言語の行（`.menu-language`）→ 言語の順の操作に書き換える。
- `auth-header.spec.ts` の `.account-avatar` の確認（`aria-hidden="true"`、ボタンの文字が空）は今の実装のまま通るはずだが、走らせていない（未確認）。足すなら、同じアドレスで同じ SVG になること、ウォレットのない状態で人のアイコンが出ることを確かめる。
- メニューボタンとロゴの間（768px 以上 12px、767px 以下 8px）の確認を足す。

### 実装

- Jazzicon は 9.9KB（gzip）あり、アカウントの部品はどのページでも読み込まれる。ウォレットのアドレスが分かってから `import("@metamask/jazzicon")` で読むようにすると、未ログインの初回表示に響かない。
- `jazzicon` は DOM を使うので、サーバーの描画では呼ばない。読み込み中の骨組みは今の 40px の丸のままでよい。
- 同じアドレスの絵を何度も作らないよう、`アドレス:直径` で作った要素をキャッシュし、`cloneNode` で使い回すとよい（MetaMask の design system と同じやり方）。

## 未確認

- 本番のログイン済みの画面は撮っていない。本物の Privy のログインが要るため。代わりに、本番と同じ release ブランチ（`ec892c2`）をローカルの design-review ビルド（模擬セッション）で撮った。変更前の未ログインは本番の testnet.luster.finance で撮った。
- MetaMask の画面で、同じ Solana のアカウントが同じ Jazzicon になるかは見ていない。seed の決め方とパッケージが同じことをソースで確かめただけ。
- 実機の iPhone・Android は見ていない。WebKit の SP（390px）は Playwright の WebKit で確認した。
- スクリーンリーダーの実際の読み上げは聞いていない。aria の属性とフォーカスの移動だけを確認した。
- e2e は走らせていない（`.pref-trigger` を使うものはこのモックで壊れる）。
