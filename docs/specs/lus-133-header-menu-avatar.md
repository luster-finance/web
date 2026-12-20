# LUS-133 左端のメニューと生成アバター（デザインモック）

[LUS-133](https://linear.app/luster-finance/issue/LUS-133) のモック。LUS-131 で公開したヘッダーをもとに、言語の切り替えを左端のメニューへ移し、アカウントの入口をロゴと見分けられるアバターに替える。このブランチのコードは見た目を確かめるための試作で、Tech Lead が本実装で作り直す前提にしている。

画像は [docs/evidence/LUS-133](../evidence/LUS-133/)、撮影と合成のスクリプトは [scripts/lus-133-mock](../../scripts/lus-133-mock/) にある。元の撮影画像（`raw/`、約 29MB）はリポジトリに入れていない。design-review ビルドを `CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH=scripts/design-review/wrangler.pack.jsonc bunx vite dev --mode design-review --port 5191` で起動し、`before.ts`（変更前の release ブランチで実行）、`after.ts`、`avatar-sheet.ts`、`compose.ts` の順に `bun run` すると作り直せる。

## 調査の結果

- ヘッダーは [src/site.tsx](../../src/site.tsx)。左端はホームへのリンク（PC は `lockup-ink.svg`、640px 未満と 640〜820px は `mark-ink.svg`）だけで、**ログイン前後とも PC・SP とも、左端から開くメニューはない**。右端に地球のボタン（[src/i18n/switcher.tsx](../../src/i18n/switcher.tsx) の `Switcher`）とアカウント（[src/account-menu.ts](../../src/account-menu.ts)）が並ぶ。
- 言語の保持は 3 段構え。`?lang=` が最優先、次に Cookie `luster_locale`（1 年、`SameSite=Lax`、https では `Secure`）、最後に `Accept-Language`（[src/i18n/preferences.ts](../../src/i18n/preferences.ts)）。選ぶと URL の `lang` を書き換え、`html[lang]`、表示通貨、title・canonical・OGP をその場で差し替える。localStorage は使わない。
- アカウントの入口は 40px の `primary`（墨 #16140F）の丸に、`mark-ink.svg` を `luster-highlight` の色でマスクしたもの。**ロゴのコインマークそのもの**なので、SP ではヘッダーの左右両端に同じコインが並ぶ（[02-header-sp-before-after.png](../evidence/LUS-133/02-header-sp-before-after.png) の 3 枚目）。

「左端のメニュー」は今の画面に対応する部品がないため、次のように置くことにした。

- ヘッダーの左端、ロゴの左に 40×40 のメニューボタン（三本線のアイコン）を置く。PC も SP も同じ位置にする。
- ロゴをメニューの入口にする案は採らない。ロゴがホームへのリンクであることは広く知られた約束事で、押すとメニューが開くと戸惑うため。

## メニューの構成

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

- 開いた直後は「地球＋今の言語」の 1 行だけを見せ、押すとその場に 4 言語を開く。DESIGN.md の言語のメニューのルール 4（SP の「地球 + 今の言語」の行）と同じ形にした。
- 言語は各言語の表記で並べ、今の言語にチェックを付ける。「EN/JA」のような文字のボタンにはしない。
- メニューには今のところ言語しか置かない。ほかの項目（ヘルプなど）は今回は足さない。
- 未ログインの見た目は、地球のボタンを消したことと、左端にメニューボタンが増えたことのほかは変えない。SIGN IN は 96×40 のまま。

### 寸法

| 部品             | PC                                                                  | SP（639px 以下）                                    |
| ---------------- | ------------------------------------------------------------------- | --------------------------------------------------- |
| メニューボタン   | 40×40、`surface` の面、`outline` の枠、開いている間は枠を `primary` | 同じ                                                |
| ボタンとロゴの間 | 12px                                                                | 0px（ボタンとマークが近づく。bar の gap 8px − 8px） |
| パネル           | 幅 240px、左端をボタンにそろえて 8px 下、角丸 12px、`--shadow`      | 幅 `min(280px, 100vw − 32px)`                       |
| 言語の行         | 高さ 44px                                                           | 48px                                                |
| 4 言語の行       | 高さ 40px、文字の頭を「English」の頭にそろえる（左 42px）           | 48px                                                |

動きは既存の言語のメニューと同じで、開くとき 150ms、閉じるとき 120ms、`--ease-out`、`scale(.96)` から。`transform-origin` は左上（ボタンの位置）にする。シェブロンは 150ms で 180° 回す。

### フォーカスと aria

- メニューボタン：`aria-label` は「Menu」（各言語の訳は既存の `Menu`）。`aria-haspopup="menu"`、`aria-expanded`、`aria-controls="site-menu-panel"`。
- 言語の行：`role="menuitem"`、`aria-expanded`、`aria-controls`。読み上げ名は「Language: English」。
- キーボード：Enter・Space・↓ で開き、言語の行にフォーカスする。→ で展開、← で畳んで言語の行に戻る。↑↓・Home・End で見えている行を移動する。Escape で閉じてボタンにフォーカスを戻す。言語を選ぶと閉じてボタンにフォーカスを戻す。
- 外側を押すと閉じる（トーストの上は除く）。PC と SP でメニューが開いている間は、トーストをメニューの下へ移す（既存の `luster-header-menu` の仕組みに `.site-menu-panel[data-open]` を加えた）。

Chromium と WebKit の PC・SP の 4 条件で、上の操作と保持を確かめた（[checks.json](../evidence/LUS-133/checks.json)）。ページのエラーは 0 件だった。

### 保持の動作

変えていない。選んだ言語は今までと同じ Cookie と URL の `lang` に書き、表示通貨は言語で決まる。日本語を選んでから `?lang` なしで開き直すと、`lang=ja`、通貨 JPY、メニューの読み上げ名「メニュー」で表示された。

## アバター

### 決め方

```
ウォレットのアドレス（base58 文字列）＋ ":" ＋ 案の名前
  → FNV-1a（32bit）で 1 つの数にする
  → mulberry32 でそこから乱数の列を作る
  → 列の先頭から、色 2 つ・地の色・模様を順に決める
  → 40×40 の SVG（r=19 の円で切り抜き、白い縁 2.5、外側に outline の 1px）
```

- 入力はアドレスだけ。通信も外部のアバターサービスも使わない。同じアドレスなら何度描いても同じ SVG になる（[avatar-sheet-chromium.png](../evidence/LUS-133/avatar-sheet-chromium.png) の各行の右端が 2 回目）。
- 実装は [src/avatar.ts](../../src/avatar.ts) の `avatarSvg(address, style)`。モックでは URL の `?avatar=facets|glow|segments` で案を切り替える（既定は A）。
- ウォレットのないログイン状態では、`secondary` の線の人のアイコンを出す。Luster のマークは使わない。

### ロゴと見分けるための決まり

- 形は正円にし、白い縁と `outline` の外枠を付ける。ロゴは傾いた楕円で縁がない。
- 墨（#16140F）を使わない。いちばん暗い色でも slate #6E6A60 にする。ロゴは墨一色。
- 地は cream か highlight の明るい色にする。24px でも「明るい丸」と「黒い楕円」で見分けられる。

### パレット

| 名前      | 値      | 由来                                       |
| --------- | ------- | ------------------------------------------ |
| cream     | #F6F4EE | neutral                                    |
| highlight | #F3E3B5 | luster-highlight                           |
| gold      | #A8823A | tertiary                                   |
| sand      | #D8C08E | gold と highlight の中間（追加）           |
| clay      | #C0836A | negative を highlight 寄りに明るく（追加） |
| sage      | #7F9D8A | positive を明るく（追加）                  |
| slate     | #6E6A60 | secondary                                  |
| stone     | #B9B4A6 | tier-common                                |

地は cream・highlight のどちらか、模様の 2 色は gold・sand・clay・sage・slate・stone の 6 色から異なる 2 色を選ぶ。

### 寸法

| 場所                           | 寸法                               |
| ------------------------------ | ---------------------------------- |
| ヘッダーのアカウントボタン     | 40px（LUS-131 の 40px の丸を維持） |
| アカウントメニューの見出しの行 | 32px                               |
| 確認した最小寸法               | 24px                               |

### 3 案の比較

| 案          | 中身                                                | 良い点                                                                                                                                | 弱い点                                                                                                                                    |
| ----------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A. Facets   | 4×4 のマスを対角で 2 つの三角に分け、左右対称に塗る | 24px でも人ごとの違いがいちばんはっきりしている。角ばった形で、なめらかなロゴの楕円と形が違う。精密な印象が「trading terminal」に合う | GitHub などの identicon に似る。左右対称なので、まれに顔に見える。slate が多いと全体が暗めになる                                          |
| B. Glow     | 明るい地に 2 色のぼかした光を重ねる                 | いちばん柔らかく、上品に見える                                                                                                        | 24px ではどの人もベージュの丸に見え、見分けにくい。DESIGN.md は highlight を面に塗らず、グラデーションを控える方針で、それとぶつかる      |
| C. Segments | 6 つに区切った輪を 3 つの色で塗り、中心に丸を置く   | 整っていて落ち着いている。色の数が少なく、パレットから外れない                                                                        | 輪と区切りがコインの縁（ギザ）や計器に見えることがある。DESIGN.md の「丸はコインを意味する」とぶつかりやすい。人ごとの違いは A より少ない |

**推奨は A（Facets）**。「ロゴと見分けられる」と「同じ人だとわかる」の両方を、いちばん小さい 24px で満たしているため。顔に見える問題が気になる場合は、左右対称をやめて回転対称にすると和らぐ。

## 既存の文書・コードとのずれ

- DESIGN.md の「アカウントの 40px の丸と言語の地球は PC・SP の両方に表示する」と、言語のメニューのルール 4（PC は右上の地球の下に開く）は、この変更で古くなる。本実装のときに直す。
- DESIGN.md のルール 6 は「ヘッダーの Sign in は塗りの主要なボタン」と書いているが、本番は枠線のボタン（`btn-secondary`）。今回は「未ログインの見た目は変えない」という指示に従い、本番に合わせて触っていない。
- e2e の 8 ファイル（`header`・`preferences`・`routes` ほか）は `.pref-trigger` を使っている。このモックでは直していないので、本実装で `.menu-trigger` → 言語の行 → 言語の順に書き換える必要がある。

## 未確認

- 本番のログイン済みの画面は撮っていない。本物の Privy のログインが要るため。代わりに、本番と同じ release ブランチ（`ec892c2`）をローカルの design-review ビルド（模擬セッション）で撮った。
- 実機の iPhone・Android は見ていない。WebKit の SP（390px）は Playwright の WebKit で確認した。
- スクリーンリーダーの実際の読み上げは聞いていない。aria の属性とフォーカスの移動だけを確認した。
