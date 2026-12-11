---
version: alpha
name: Luster Web
description: testnet.luster.finance のアプリ画面（Market・Profile）で使う値と使い方。ブランド共通の正本は luster-finance/lp の docs/DESIGN.md。
colors:
  primary: "#16140F"
  on-primary: "#FFFFFF"
  secondary: "#6E6A60"
  tertiary: "#A8823A"
  neutral: "#F6F4EE"
  surface: "#FFFFFF"
  on-surface: "#16140F"
  outline: "#E3DFD4"
  luster-highlight: "#F3E3B5"
  positive: "#2F6F55"
  negative: "#A8432F"
  error: "#B4442E"
  sk: "#E9E5DA"
  tier-grail: "{colors.tertiary}"
  tier-rare: "{colors.primary}"
  tier-scarce: "{colors.secondary}"
  tier-common: "#B9B4A6"
typography:
  headline-md:
    fontFamily: Newsreader
    fontSize: 40px
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Newsreader
    fontSize: 28px
    fontWeight: 400
    lineHeight: 1.2
  body-md:
    fontFamily: Geist
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.55
  body-sm:
    fontFamily: Geist
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  label-lg:
    fontFamily: Geist
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1
  label-md:
    fontFamily: Geist Mono
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1
    letterSpacing: 0.08em
  label-sm:
    fontFamily: Geist Mono
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1
    letterSpacing: 0.08em
  data-md:
    fontFamily: Geist Mono
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: '"tnum" 1'
rounded:
  none: 0px
  sm: 6px
  md: 10px
  lg: 16px
  full: 9999px
spacing:
  margin: clamp(16px, 4vw, 48px)
  max: 1200px
  header: 72px
  header-mobile: 64px
components:
  page:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
  luster-sweep:
    backgroundColor: "{colors.luster-highlight}"
  tier-dot-grail:
    backgroundColor: "{colors.tier-grail}"
    rounded: "{rounded.full}"
  tier-dot-rare:
    backgroundColor: "{colors.tier-rare}"
    rounded: "{rounded.full}"
  tier-dot-scarce:
    backgroundColor: "{colors.tier-scarce}"
    rounded: "{rounded.full}"
  tier-dot-common:
    backgroundColor: "{colors.tier-common}"
    rounded: "{rounded.full}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.full}"
    padding: 22px
    height: 48px
  button-primary-disabled:
    backgroundColor: "{colors.secondary}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.full}"
    padding: 16px
    height: 48px
  button-small:
    rounded: "{rounded.full}"
    padding: 14px
    height: 40px
  button-draw:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.full}"
    height: 56px
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.secondary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    padding: 8px
  chip-selected:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
    padding: 24px
  modal:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
    padding: 24px
    width: 600px
  token-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    height: 64px
    padding: 16px
  price-positive:
    textColor: "{colors.positive}"
    typography: "{typography.data-md}"
  price-negative:
    textColor: "{colors.negative}"
    typography: "{typography.data-md}"
  placeholder:
    backgroundColor: "{colors.sk}"
    rounded: "{rounded.sm}"
---

# Luster Web — Design System

ブランド共通の正本は [lp の DESIGN.md](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md) で、色・書体・形・言葉のルールはそちらが上位になる。ブランドの考え方と言葉のルールは lp の [Overview](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#overview)、ロゴは [Logo](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#logo)、画像は [Imagery](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#imagery) に従う。このファイルには `testnet.luster.finance` のアプリ画面で使う値と使い方だけを書く。

[Google Labs DESIGN.md 形式](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)（version: alpha）に従う。冒頭の YAML のトークンが正の値で、本文はその使い方を書く。値を変えるときは、このファイルのトークンと [src/style.css](../src/style.css) を同じ変更で直す。web の画面は 12/21 のデモの後に lp の値へ揃える。それまでは `src/style.css` と値が違う所がある。

## Overview

Solana Devnet のコインガチャと円建てチケットのアプリで、画面は Market と Profile の 2 つ。見た目は lp と同じ **"Private bank meets trading terminal"** を軸にし、white theme だけを使う。アプリの画面では、一番大事な情報と操作がすぐわかることと、読み込みや状態の切り替えで画面が動かないことを優先する。

## 情報の量と表し方

原則は、**人の注意は、売上につながる 1 つの操作のために使わせる。読ませる量を最小にする**。画面を足すときも直すときも、次の 3 つに従う。理由はオーナーの指摘（2026-12-11）の「AI slop過ぎる」「重要なのは売上をあげること」。

1. **文字で説明せず、形で伝える**：アイコン・トグル・色・位置・動きで伝え、文字は名前と数値に絞る。
   - 例：「詳細」の文字のボタンは、開閉のトグル（シェブロン）にする。言語の切り替え「EN」「JA」は、地球のアイコンにする。アイコンだけのボタンには `aria-label` を付ける。グラフの期間やコインの通し番号のように値そのものを選ぶ操作は、文字の Chips のままにする。
   - 理由：「何でも文字で表そうとしない」（詳細ボタンは toggle ボタン、言語切り替え（EN/JA）は global icon）。
2. **1 画面に目的は 1 つ**：売上につながる操作を 1 つ決め、その判断に要るもの（価格・残数・確率など）だけを残す。ほかは削るか畳む。迷ったら消す。
   - 例：LP は Try testnet、購入の画面は購入、Web アプリのガチャの画面（Market の抽選）はガチャを引く。Profile のように確認が目的の画面では、保有コインや抽選の履歴がその目的に要るものになる。
   - 理由：「画面に表示する情報量は取捨選択する、重要なのは売上をあげることなのでそこに直結するボタンや動線が滑らかに到達出来るようにそれ以外の余計な情報は可能な限り削る」。
3. **必要な時に必要な分だけ見せる**：初めての人への案内（オンボーディング）も、操作の流れの中で短く見せる。説明文を先にまとめて読ませない。
   - 例：1 手順 1 メッセージにし、絵や動きで見せ、飛ばせるようにする。
   - 理由：「onboardも丁寧に(ただ文字で圧倒しない)」。

## Colors

色の役割と値は lp の [Colors](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#colors) と同じにする。本文の文字は `on-surface`、Luster sweep の光の帯とテキスト選択の背景は `luster-highlight` にする。アプリでは次の使い方が加わる。

- **Placeholder（`sk`）**：後から届く値の枠（プレースホルダー）の面に使う。
- **Tier（`tier-grail`・`tier-rare`・`tier-scarce`・`tier-common`）**：賞品の tier の印（名前の前の点、排出率のバー、Grail の賞品カードの枠）にだけ使う。tier は名前の文字とバーの長さで見分けられるようにし、色は補助にする。

## Typography

書体の役割と段階は lp の [Typography](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#typography) と同じにし、フォントは `public/fonts/` の自前の woff2 を読み込む。ページの見出しは `headline-md`、シートやパネルの見出しは `headline-sm`、本文は `body-md`、補足は `body-sm` にし、見出しの字間は lp の値に合わせて詰める。価格・金額・数量・残り枚数は `data-md`（Geist Mono の等幅数字）にする。

- **差し替え**：書体が差し替わるときに文字を動かさない。英字の subset を先読みし、代替フォント（Georgia・Arial）の大きさと縦の寸法を web フォントに合わせる。文字の箱は行の高さを固定し、隣の要素の位置が文字の幅で変わらないようにする。
- **日本語・中国語（簡体字）・韓国語**：見出しも本文も OS 標準のゴシック体で表示し、そのための web フォントは追加で読み込まない。数字と英字は今の書体（Newsreader・Geist・Geist Mono）のままにする。この表示は [LUS-60](https://linear.app/luster-finance/issue/LUS-60)（[PR #16](https://github.com/luster-finance/web/pull/16)）で実装した。

## Layout

- ヘッダー・本文・フッターは同じ幅にそろえる。幅は `max` まで、左右の余白は `margin` にする。
- ヘッダーは画面の上に固定し、高さは `header`（モバイルでは `header-mobile`）にする。
- 1 画面で一番大事な情報 1 つと操作 1 つが、見てすぐわかるようにする。情報や文字を羅列するだけの画面にしない。
- 主要な操作の位置と画面の高さを、読み込み中・データ到着時・状態の切り替えで動かさない（layout shift を起こさない）。
  - ページはサーバーで最終の寸法のまま描く。後から届く値には、届いた後と同じ寸法のプレースホルダーを先に置く。
  - 値が変わる要素（金額、残り枚数、アカウントのボタンなど）は幅を固定し、数字は等幅（`tnum`）にする。
  - 本文の高さを画面の高さ以上にし、後から伸びる一覧が見えている要素を押し下げないようにする。スクロールバーの幅は常に確保する。
  - シートは最上位のレイヤー（top layer）に開き、ページの要素を動かさない。
  - 確かめ方は [fix-layout-shift のスキル](../.agents/skills/fix-layout-shift/SKILL.md) に従う。

## Elevation & Depth

階層は lp の [Elevation & Depth](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#elevation--depth) と同じく色の段差で表す。影は `--shadow` の 1 種類にして、浮いている要素（シート、ドロップダウン）にだけ付ける。シートの背後は墨色を薄く敷き、`blur(4px)` をかける。

## Shapes

- 操作できる要素（ボタン、チップ、ヘッダーのナビゲーション、select）はピル型（`rounded.full`）にする。
- カード、シート、ページの大きなパネル（Market の抽選のパネル、Profile のウォレットのカード）、一覧、グラフの枠は `rounded.lg`、その中の小さな面と選択肢・通知は `rounded.md`、プレースホルダーは `rounded.sm` にする。

## Components

- **Buttons**：主要なボタン（`button-primary`）は 1 画面に 1 つにする。抽選と支払いの操作は、その一番大きい形（`button-draw`）にしてパネルの幅いっぱいに置く。ほかの操作は `button-secondary`、ヘッダーやシートの中の小さな操作は `button-small` の高さにする。ボタンの `padding` は左右の余白で、上下には余白を取らず `height` で高さを決める。ホバーでは Luster sweep を 1 回流し、押下中は `scale(0.98)` にする。読み込み中はスピナーを表示して無効にし、無効の主要なボタンは `secondary` の塗り（`button-primary-disabled`）にする。
- **Focus**：ボタン、リンク、選択肢は `tertiary` の 2px の枠を要素から 5px 離して出す。
- **Chips**：コインの通し番号とグラフの期間を選ぶのに使う。文字は `label-md`（等幅・大文字）で `secondary` の色にし、選択中は墨色の塗り（`chip-selected`）にする。もう無い番号は破線の枠にする。
- **Cards**：Market の賞品と Profile のコインは同じカード（`card`）で出す。写真・token name・tier・グレードまたは通し番号・値を載せる。もう無い賞品は写真をグレーにして薄くする。
- **Sheets**：コインの詳細、抽選の結果、トークンでの支払い、抽選の決まり方は、ページを移らずにシート（`modal`）で開く。面は `neutral`、枠は `outline`、幅は最大 600px にする。モバイルの幅では画面の下から出る全幅のシートにし、上の角だけ丸め、下に safe area の分を足す。閉じるボタンはスクロールしても右上に残す。
- **Rows**：一覧の 1 行（`token-row`）は左にコインのサムネイル（40px の正円）を置く。`height` は最小の高さ、`padding` は左右の余白で、長いラベルは折り返し、行を伸ばして収める。
- **Price**：価格・騰落は `data-md` の等幅数字で、上昇は `price-positive`、下降は `price-negative` の色と `▲` `▼` の記号を付ける。今の画面（コインの詳細シートの価格グラフ、Market の支払いシートの 24h）は `+` `−` の記号で、12/21 のデモの後に `▲` `▼` へ揃える。
- **Placeholders**：後から届く値の枠（`placeholder`）は最終の寸法と形で描き、文字は出さずに `sk` の面を静かに明滅させる。
- **Header**：ページ上部では透明の背景にし、スクロール後は `neutral` を 60% の不透明度にした背景に `backdrop-filter: blur(16px) saturate(140%)` をかけ、下罫線を `outline` にする。今いるページのナビゲーションは `surface` の面と `outline` の枠で示す。
- **Charts**：線は `primary` の 1 本、1.5px にし、下の塗りは付けないかごく薄くする。軸と罫線は `outline`、基準の価格は `tertiary` の破線で示し、値の目盛りは右に置く。

## Motion

動きの性格、イージング（`--ease`・`--quick`）、長さ、Luster sweep、reduced motion の扱いは lp の [Motion](https://github.com/luster-finance/lp/blob/main/docs/DESIGN.md#motion) に従う。

- **抽選の演出**：抽選の処理中は、封をしたコインの円盤をゆっくり左右に振り、金の輪を回す。結果が出たら円盤を 1 回だけ裏返してコインを見せ、その上に Luster sweep を 1 回流す。`prefers-reduced-motion: reduce` のときは円盤を回さず、コインを `opacity` のフェードだけで見せ、Luster sweep は光の当たった状態で止める。

## Do's and Don'ts

- 1 画面で一番大事な情報 1 つと操作 1 つが、見てすぐわかるようにする。
- 後から届く値には、届いた後と同じ寸法のプレースホルダーを先に置く。
- 情報や文字を羅列するだけの画面にしない。
- 主要な操作の位置と画面の高さを、読み込み中・データ到着時・状態の切り替えで動かさない。
- 日本語・中国語（簡体字）・韓国語の表示のために web フォントを追加で読み込まない。
- 開閉や切り替えは、アイコンかトグルの形で伝える。
- 「詳細」「EN」「JA」のように、操作を文字で説明するボタンを置かない（値そのものを選ぶ Chips は除く）。
- 画面ごとに目的を 1 つ決め、その目的に要る情報を残す。
- 目立つ操作を 2 つ以上置いたり、迷う情報を残したりしない。
- 案内は操作の流れの中で、1 手順 1 メッセージで見せ、飛ばせるようにする。
- 長い説明文を先にまとめて読ませない。
