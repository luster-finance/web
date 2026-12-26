---
version: alpha
name: Luster Web
description: testnet.luster.finance のアプリ画面（Gacha・Market・コイン詳細・Profile）で使う値と使い方。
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

このファイルには、`testnet.luster.finance` のアプリ画面で使う値と使い方、画面を作るときに守るブランドの決まりを書く。

[Google Labs DESIGN.md 形式](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)（version: alpha）に従う。冒頭の YAML のトークンが正の値で、本文はその使い方を書く。値を変えるときは、このファイルのトークンと [src/style.css](../src/style.css) を同じ変更で直す。

## Overview

Solana Devnet のコインガチャのアプリで、主な画面は Gacha、Market、コイン詳細、Profile（加えてタブ内売買デモの `/trade-demo`）。見た目は luster.finance と同じ **"Private bank meets trading terminal"** を軸にし、white theme だけを使う。アプリの画面では、一番大事な情報と操作がすぐわかることと、読み込みや状態の切り替えで画面が動かないことを優先する。

## Brand

- **性格**：落ち着いていて、精密で、透明に見せる。煽る言い方や急かす言い方をしない。
- **言葉**：`onchain` はハイフンなしで書く。invest、returns、yield、profit、guaranteed、Live、Now trading、Partnered with と、それを思わせる訳語は使わない。
- **ロゴ**：`public/brand/` のファイルをそのまま使う。広い幅では `lockup-ink.svg`（高さ 26px）、狭い幅では `mark-ink.svg`（28px）を置く。文字は `Luster` だけにし、`Luster Finance` はロゴに入れない。明るい面では墨色の単色にし、金、グラデーション、影、輪郭線を付けない。比率、間隔、傾きを変えず、周りにロゴの高さの半分以上の余白を空ける。
- **画像**：主役はコインの写真にする。均一な白い背景に、左上からの斜めの光で、レリーフと摩耗が見えるようにする。生成した画像は架空のコインとして扱い、実在の鑑定会社のロゴ、認証番号、実在のトークンのロゴを写し込まない。他社やチェーンのロゴは、公式の配布物をそのまま使う。
- **図案**：円はコインとトークンの意味に使い、飾りのためには増やさない。人物の横顔、月桂冠、王冠、`$` の入ったコイン、Bitcoin を思わせる形を、ブランドの図案に使わない。

## 情報の量と表し方

原則は、**一番スムーズな流れ（LP → サインイン → Web アプリで SOL を入れる → ガチャを回す）を、滞らせずに誘導する**。画面を足すときも直すときも、次の 3 つに従う。理由はオーナーの指摘（2026-12-11）の「AI slop過ぎる」。

1. **伝わる操作は、文字のボタンにしない**：見慣れたアイコンやトグルで伝わる操作は、それを使う。全部をアイコンにするわけではないが、次のようなものは目につく。
   - 例：「詳細」の文字のボタンは開閉のトグル（シェブロン）にする。アイコンだけのボタンには `aria-label` を付ける。一覧の絞り込みとグラフの期間を選ぶ Chips は、文字のままにする。
   - 理由：「何でも文字で表そうとしない」「全てをそうするわけじゃないけど」例に挙げたようなものは目につく。
2. **流れの次の一歩へ、迷わず進めるようにする**：画面ごとに次の一歩を決め、それを滞らせる情報や迷わせる情報は削るか畳む。判断に要る情報（価格・残数・確率など）は残す。
   - 例：LP は Try testnet からサインインへ、Web アプリは SOL を入れてガチャを回す（Market の抽選）へ進める。Profile のように確認が目的の画面では、保有コインや抽選の履歴は残す。
   - 理由：「一番スムーズなuser storyだからそれを滞ることなく誘導できるUIであるべき」「画面に表示する情報量は取捨選択する」。
3. **案内は丁寧に、文字で圧倒しない**：初めての人への案内（オンボーディング）は、流れの中で短く見せる。ガチャの画面には案内のシートを置かない（[抽選の画面のルール](#抽選の画面のルール2026-12-11) の 9）。
   - 例：1 手順 1 メッセージにし、絵や動きで見せ、飛ばせるようにする。
   - 理由：「onboardも丁寧に(ただ文字で圧倒しない)」。

## 抽選の画面のルール（2026-12-11）

オーナーが本番の画面を見て決めたルール。「」内はオーナーの言葉。

1. **抽選のボタンの文字は「Draw now」だけにする**：ガチャのパネル、スマホの固定バー、コインの画面、Market のパックのカードで同じ文字にする。ボタンの中に価格や「Free」を書かない（小さなコインのアイコンは残す）。押した後も、処理中や確認が要る時も、文字と見た目は変えない。変えるのは引けない時だけで、売り切れは「All coins drawn」、受け付けていない間は「Not open now」にする。
   - サインイン前は「Sign in to draw」にせず、押したら Privy のサインインを直接開き、サインインが済んだら追加のタップなしで次の段階へ進む。残高が足りなければ「Add SOL to draw」にせず、押したら Add SOL のシートを開く。足りるかどうかは、代金、ネットワーク費用、口座に残す最低額の合計で決める。売り切れなどで引けない時は、Add SOL を開かない。案内は Draw と Privy の間に挟まない（9 のとおり、案内そのものも置かない）。結果のシートの「Draw again」は残す。
   - 処理中は、ボタンではなくパックの演出で伝える。ボタンの下には、説明もリンクも置かない。外部ウォレットで署名が終わらない時、断られた時、確認できない時、返金した時だけ、トーストで伝える。パックの画像とパネルの大きさは変えない。理由:「そもそもその文字全部不要、errorとかはtoastで出すだけでいいし」(オーナーの決定、2026-12-23)。
   - 理由：「sign in to drawとかも不要 普通にdraw now とかのままloginしてなかったらprivyのmodalを自動でだして」「draw buttonのfreeみたいな文字も不要」。
2. **価格を選ぶ UI を置かない**：無料と有料の切り替え、支払い方法の選択、支払いシートへの入口を画面に置かず、抽選の道は 1 つにする。代金は 3 のとおりに出す。
   - 理由：「Free $3.10とかも選択するUI自体不要」。
3. **1 回の価格は、実際に払う代金を SOL で出す**：打ち消し線の価格と 0 は使わない。代金は設定の lamports から出し、円などに換算しない。数字は等幅で `on-surface`、単位の SOL は小さい `secondary` にする。代金とは別にかかるネットワーク費用を、ボタンのすぐ上に 1 行で出す。費用は購入のたびに計算し、「約」を付け、返金されないことを名前に書く。
   - 固定バー、Market、コイン詳細ページの抽選ボタンの近くには、押す前に価格とネットワーク費用を出す。ボタンの中と下には書かない。1行の左に価格、右に費用を置く。Profileだけは「1回あたり」を付けた2行にする。
   - 保管料を返す版では、保管料が後で戻ることを名前に書く。戻らないネットワーク手数料は、返金のトーストとProofの末尾で伝える。
   - 保管料を返す版の費用の名前は、カードが狭いときだけ括弧の前で2行に折り返す。英語と日本語は、費用の行の幅(英語は374px未満、日本語は347px未満)で2行にし、フォントが届く前と後で行数を変えない。括弧の中は1行に保つ。金額は右側の1行に保ち、名前の1行目と高さを揃える。読み込み中と読み込み後で、費用の行の高さと購入ボタンの位置は変えない。
   - 理由：代金を取る抽選に替えたため（オーナーの決定、2026-12-23。それまでは本番の価格を打ち消し線で消し、0 を出していた）。
4. **表示言語はヘッダー右端のメニューで選ぶ**。左端のロゴはホームへのリンク。右端のメニューボタンは 40×40px の操作領域に三本線を表示し、通常時は背景なし。枠・影は付けず、キーボードフォーカスのリングを残す。三本線は幅 20px、太さ 1.75px、間隔 6px で、開いている間は × に変わる。読み上げ名は変えない。直左の SIGN IN／Jazzicon との間隔は PC で 12px、SP で 8px。パネルは luster.finance のメニューと同じ見た目にする（オーナーの決定、2026-12-23）。
   - パネルはヘッダーの下端から `neutral` の面で続け、角丸も影も付けない。開いている間は、ヘッダーの面も不透明の `neutral` にして後ろを透かさず、パネルの幅だけヘッダーの下罫線を覆う。767px 以下は画面の全幅で、下にだけ 1px の `outline` を引く。768px 以上は幅 240px でボタンの右端に揃え、左・右・下に 1px の `outline` を引く。画面が低いときはヘッダーの下（SP は下タブの上）に収め、中で縦に送る。
   - パネルを開くと、English、日本語、简体中文、한국어のうち現在の言語を除いた 3 択を自言語名で表示する。各行は区切り線を含めて高さ 56px、文字は 16px、2 行目からは上に 1px の `outline` を引く。左右の余白は、767px 以下ではヘッダーの中身に揃え、768px 以上では 16px。全部の行の左に 20px の地球を置き、文字との間を 12px 空ける。先頭の地球はローカライズされた読み上げ名を持つ非操作のグループラベルで、ほかの地球は読み上げない。ホバーした行は `surface` にし、フォーカスのリングは行の内側 3px に出す。
   - 開いたときは最初の選択肢にフォーカスする。上下キーで移動し、Enter／Space で選ぶ。選択、Esc、非操作領域の外側クリックでパネルを閉じると Menu にフォーカスが戻る。
   - 共通フッターと同じ公開リンクがある場合、言語行の下に、同じ区切り線と高さのリンク行を表示する。リンクは別タブで開き、読み上げでも案内する。`↗` はリンクの行だけに付け、`secondary` で右端に寄せる。
   - 通貨の選択肢は置かず、表示通貨は言語で決める（English は USD、日本語は JPY、简体中文は CNY、한국어は KRW）。オーナーが 2026-12-11 に確定した。
5. **インデックスの遅れを文字で出さない**：「Index delayed」「Updated 0s ago」「Last indexed odds」のような取得時刻や遅れの文言と、その赤い色を使わない。Market のコインには確率をそのまま（「Draw odds 1/97」）出すか、何も出さない。抽選結果の Proof にも「Waiting for the index」や、追いつく前の「97 before → 97 now」を出さず、確定した行だけを出す。
   - 理由：「index delayed不要」。
6. **ヘッダーの Sign in は塗りの主要なボタンにする**：`primary` の塗り、`on-primary` の文字、`rounded.full`、高さ 40px、太さ 500 にし、ホバーで少し明るくする。サインイン後の残高とアドレスの表示は変えない。残高は Profile と同じく小数 4 桁（0.0915 SOL）にする。
   - 理由：「headerのsign in buttonはもう少し目立つdesignでいい」。
7. **最近の抽選は右から左へ流れるティッカーにする**：1 行で、一定の速さ（約 40px/秒）で右から左へ流れ続け、切れ目なく繰り返し、両端を薄くぼかす。PC はコインの一覧の列の幅、スマホは画面の幅に置く。動かすのは `transform` だけにし、ホバーとキーボードのフォーカスで止める。新しい抽選は流れを止めずに右から加わる。`prefers-reduced-motion: reduce` のときは動かさず、手で横にスクロールできる 1 行にする。
   - 理由：「recent pullは右から左に流れてくる感じにしてほしい、何か証券取引所的な感じのanimation」。
8. **計測は Google Analytics をそのまま使う**：同意（オプトイン）の手順や Analytics の On/Off の UI は置かない。
   - 理由：「analyticsのやつも普通にgoogle analyticsをつけるだけだからopt inとか不要」。
9. **ガチャの画面に案内と抽選の仕組みの入口を置かない**：「How Luster works」のボタンと案内のシート、Draw now の右の盾のボタン（How a draw is decided）と仕組みのシートを置かず、代わりの入口も設けない。抽選結果とコイン詳細の Proof は残す。購入前の画面には、返金と限界の説明も出さない。全文は抽選結果とコイン詳細の Proof に置く (オーナーの決定、2026-12-23)。
   - 理由：「how luster worksも不要」「抽選の仕組みも不要」。
10. **1 回あたりの期待値のラベルは「EV」にする**：全言語で表示は「EV」にし、読み上げは各言語の「期待値」にする。計算と通貨は変えない。
    - 理由：「期待値だったらEVにして」。

## Colors

色の役割と値は冒頭の YAML トークンと [src/style.css](../src/style.css) に揃える。本文の文字は `on-surface`、Luster sweep の光の帯とテキスト選択の背景は `luster-highlight` にする。アプリでは次の使い方が加わる。

- **金（`tertiary`）**：唯一のアクセントにし、強調の下線、フォーカスの枠、認証のアイコン、Grail の印、グラフの基準線に使う。ボタンの塗り、本文や小さい文字、ロゴには使わない。画面の面積の 5% 以下にする。
- **Placeholder（`sk`）**：後から届く値の枠（プレースホルダー）の面に使う。
- **Tier（`tier-grail`・`tier-rare`・`tier-scarce`・`tier-common`）**：賞品の tier の印（名前の前の点、排出率のバー、Grail の賞品カードの枠）にだけ使う。tier は名前の文字とバーの長さで見分けられるようにし、色は補助にする。

## Typography

書体の役割と段階は冒頭の YAML トークンと [src/style.css](../src/style.css) に揃え、フォントは `public/fonts/` の自前の woff2 を読み込む。ページの見出しは `headline-md`（コイン詳細のページは、767px 以下で名前が折り返して Draw now がタブの下に隠れないよう `headline-sm`）、シートやパネルの見出しは `headline-sm`、本文は `body-md`、補足は `body-sm` にし、見出しの字間は、英語の `headline-md` だけ -0.01em 詰め、`headline-sm` と英語以外の見出しは 0 にする。価格・金額・数量・残り枚数は `data-md`（Geist Mono の等幅数字）にする。

- **差し替え**：書体が差し替わるときに文字を動かさない。英字の subset を先読みし、代替フォント（Georgia・Arial）の大きさと縦の寸法を web フォントに合わせる。文字の箱は行の高さを固定し、隣の要素の位置が文字の幅で変わらないようにする。
- **日本語・中国語（簡体字）・韓国語**：見出しも本文も OS 標準のゴシック体で表示し、そのための web フォントは追加で読み込まない。数字と英字は今の書体（Newsreader・Geist・Geist Mono）のままにする。日本語の見出しは語の途中で折らず、スマホで 2 行になるものは `src/i18n/messages.ts` に折ってよい位置（`\u200b`）を入れる。

## Layout

- ヘッダー・本文・フッターは同じ幅にそろえる。幅は `max` まで、左右の余白は `margin` にする。
- ヘッダーは画面の上に固定し、高さは `header`（767px 以下では `header-mobile`）にする。ページの上端では背景も下の罫線も透明にし、スクロールしたら `neutral` の 60% に `blur(16px) saturate(140%)` をかけた面と `outline` の下罫線を 450ms で出す。スクロールした位置へ戻ったときなど、ページが一度に飛んだときは、本文が透けて見えないよう、すぐに出す。ナビゲーションがヘッダーの中にある 640px 以上では、この面が出ている間、後ろの硬貨と重なっても読めるよう、選んでいないナビゲーションの文字を `secondary` から `primary` に、面と同じ時間とイージングで変える。切り替えで要素を動かさない。
- 1 画面で一番大事な情報 1 つと操作 1 つが、見てすぐわかるようにする。情報や文字を羅列するだけの画面にしない。
- 主要な操作の位置と画面の高さを、読み込み中・データ到着時・状態の切り替えで動かさない（layout shift を起こさない）。
  - ページはサーバーで最終の寸法のまま描く。後から届く値には、届いた後と同じ寸法のプレースホルダーを先に置く。
  - 値が変わる要素（金額、残り枚数、アカウントのボタンなど）は幅を固定し、数字は等幅（`tnum`）にする。
  - 本文の高さを画面の高さ以上にし、後から伸びる一覧が見えている要素を押し下げないようにする。スクロールバーの幅は常に確保する。
  - シートは最上位のレイヤー（top layer）に開き、ページの要素を動かさない。
  - 確かめ方は [fix-layout-shift のスキル](https://github.com/luster-finance/web/blob/main/.agents/skills/fix-layout-shift/SKILL.md) に従う。

## Elevation & Depth

階層は色の段差で表す。影は `--shadow` の 1 種類にして、浮いている要素（シート、ドロップダウン）にだけ付ける。ヘッダー右端のメニューはヘッダーと 1 枚の面に見せるので、影を付けない。シートの背後は墨色を薄く敷く。`blur(4px)` はかけない。Linux の WebKit で 1 コマの最長が約 50ms から 110〜200ms に延び、シートの開閉で背後の暗さが途切れるためで、軽い方法が見つかれば戻す（[LUS-166](https://linear.app/luster-finance/issue/LUS-166)）。

## Shapes

- 操作できる要素（ボタン、チップ、ヘッダーのナビゲーション、select）はピル型（`rounded.full`）にする。
- カード、シート、ページの大きなパネル（Market の抽選のパネル、Profile のウォレットのカード）、一覧、グラフの枠は `rounded.lg`、その中の小さな面と選択肢・通知は `rounded.md`、プレースホルダーは `rounded.sm` にする。

## Components

- **Buttons**：主要なボタン（`button-primary`）は 1 画面に 1 つにする。抽選の操作は、その一番大きい形（`button-draw`）にしてパネルの幅いっぱいに置く。ほかの操作は `button-secondary`、ヘッダーやシートの中の小さな操作は `button-small` の高さにする。ボタンの `padding` は左右の余白で、上下には余白を取らず `height` で高さを決める。ホバーでは Luster sweep を 1 回流し、押下中は `scale(0.98)` にする。読み込み中はスピナーを表示して無効にし、無効の主要なボタンは `secondary` の塗り（`button-primary-disabled`）にする。抽選ボタンは購入中も文、色、操作可能な見た目を保ち、同じ購入への再入力は一度に処理する。「抽選終了」と「準備中」は、押す前から引けない場合に表示する。
- **Focus**：ボタン、リンク、選択肢は `tertiary` の 2px の枠を要素から 5px 離して出す。
- **Chips**：一覧の絞り込みとグラフの期間を選ぶのに使う。文字は `label-md`（等幅・大文字）で `secondary` の色にし、選択中は墨色の塗り（`chip-selected`）にする。円はコインの意味に使うので、チップは横長のピルに見える大きさにする。一覧の絞り込みは見える高さを 32px、押せる範囲を縦 44px にする。
- **Cards**：Market の賞品と Profile のコインは同じカード（`card`）で出す。NFT ごとに写真・表示名・tier・値を載せる。もう無い賞品は写真をグレーにして薄くする。
- **Sheets**：コインの詳細、抽選の結果、入金は、ページを移らずにシート（`modal`）で開く。面は `neutral`、枠は `outline`、幅は最大 600px にする。例外はコインの詳細のシートの幅だけで、写真と情報を 2 列に並べるため最大 960px にする（面・枠・角丸・背後の暗さはほかのシートと同じ）。モバイルの幅では画面の下から出る全幅のシートにし、上の角だけ丸め、下に safe area の分を足す。閉じるボタンはスクロールしても右上に残す。
- **Rows**：一覧の 1 行（`token-row`）は左にコインのサムネイル（40px の正円）を置く。`height` は最小の高さ、`padding` は左右の余白で、長いラベルは折り返し、行を伸ばして収める。
- **Price**：価格・騰落は `data-md` の等幅数字で、上昇は `price-positive`、下降は `price-negative` の色と `▲` `▼` の記号を付ける。記号は読み上げず、上昇・下落と読ませる。
- **Placeholders**：後から届く値の枠（`placeholder`）は最終の寸法と形で描き、文字は出さずに `sk` の面を静かに明滅させる。
- **Header**：Sign in は塗りの主要なボタン（`button-small` の高さ）にする。ページ上部では透明の背景にし、スクロール後は `neutral` を 60% の不透明度にした背景に `backdrop-filter: blur(16px) saturate(140%)` をかけ、下罫線を `outline` にする。今いるページのナビゲーションは `surface` の面と `outline` の枠で示す。
- **Charts**：線は `primary` の 1 本、1.5px にし、下の塗りは付けないかごく薄くする。軸と罫線は `outline`、基準の価格は `tertiary` の破線で示し、値の目盛りは右に置く。

## Motion

動きは落ち着いた速さにし、揺り戻しや跳ねる動きを使わない。例外は、抽選の演出に書いたものだけにする。イージングは `--ease` を基本にし、押下などの素早い動きは `--quick` にする。長さは、ホバー・押下・カードが 200ms、Luster sweep と排出率バーが 450ms を目安にし、オーバーレイと画面遷移は下の表に従う。Luster sweep は左から右へ 1 回だけ流し、1 画面で同時に動くのは 1 つまでにする。`prefers-reduced-motion: reduce` のときは、ループと移動を止め、必要なものは `opacity` のフェードだけにする。

### オーバーレイと画面遷移

[LUS-103 のオーナー指示](https://linear.app/luster-finance/issue/LUS-103) に基づき、オーバーレイは開くときも閉じるときも非線形に動かす。動かすのは `transform` と `opacity`。閉じる途中で開き直したら、その位置と透明度から反転する。離脱時は待たずに後片付けする。スピナーなど一定速度で回り続けるものに限り、`linear` を使う。

| 対象                               |   開く | 閉じる | イージング                                            |
| ---------------------------------- | -----: | -----: | ----------------------------------------------------- |
| ポップオーバー、アカウントメニュー | 150 ms | 120 ms | `--ease-out` `cubic-bezier(.23,1,.32,1)`              |
| ヘッダー右端のメニュー             | 200 ms | 200 ms | `--quick`                                             |
| 中央モーダル                       | 200 ms | 150 ms | `--ease-out`                                          |
| 下から出るシート                   | 400 ms | 300 ms | `--ease-drawer` `cubic-bezier(.32,.72,0,1)`           |
| 中央モーダルの暗幕                 | 300 ms | 200 ms | `--ease-out`                                          |
| 下から出るシートの暗幕             | 300 ms | 300 ms | 開くときは `--ease-out`、閉じるときは `--ease-drawer` |
| トースト                           | 220 ms | 150 ms | `--ease-out`                                          |

- モーダルとシートは共通の `dialog.sheet` を使う。閉じる動きが終わるまで暗幕、フォーカスの範囲、背景のスクロール固定を保ち、閉じたら元のボタンにフォーカスを戻す。閉じる途中のシートや、その中の通知を押している間は、動きが終わっても、離してクリックが届くまでシートを外さない（[LUS-178](https://linear.app/luster-finance/issue/LUS-178)、[LUS-169](https://linear.app/luster-finance/issue/LUS-169)）。先に外すと、ブラウザがクリックを捨てるか、別の場所に当てるため。指で離した後にクリックが届かない時は 300 ms で、離したことが届かない時は次に押して離した後に外す。トーストは右 20px から現れ、右 20px に消える。動きを減らす設定では同じ時間のフェードだけにする。PC はヘッダーの下 12px で幅 360px、SP は下 8px で左右 16px。新しい順に 3 件まで表示し、隠れた通知も保持する。エラーは閉じる操作まで残り、成功とお知らせは 4 秒＋1文字につき60ms、最大8秒で消える。購入のトーストでは、ほかの人が抽選中のお知らせは自動で消し、購入の結果と失敗は閉じるまで残す。購入のトーストは同時に 1 つだけにする。ポインターとキーボードフォーカスの両方が離れてから残り時間を数える。
- [LUS-143](https://linear.app/luster-finance/issue/LUS-143) の下部シートは通常設定で透過せず、上下に移動する。アカウントから Add SOL へ移るときは、アカウントのシートを閉じながら Add SOL を上に開く。その間、背後の暗さは 0.45 のまま変えない（[LUS-165](https://linear.app/luster-finance/issue/LUS-165)）。アカウントの暗幕を残し、Add SOL の暗幕は透明にしておく。アカウントのシートが下がり切ったコマで、Add SOL の暗幕に入れ替える。先に Add SOL を閉じたときは、その場で入れ替えてから通常どおり薄くする。閉じている途中のシートに次のシートを重ねて開くときは、どの組み合わせでも、PCの中央モーダルでも、暗さを同じように保つ。抽選結果の「もう一度引く」は、結果を閉じ始めてから残高を確かめるため、この間に暗幕が薄くなる。結果が閉じ切る前に Add SOL が開いたら、その時の暗さから 0.45 へなめらかに戻す。長さと曲線は、普段シートを開く時と同じにする。閉じ切った後の Add SOL は通常どおり開く。動きを減らす設定では、双方とも位置を固定し、開く 150 ms・閉じる 100 ms のフェードで切り替え、暗さは同じく 0.45 で保つ。
- ヘッダー右端のメニューは `opacity` と `translateY(-4px)` → 0 で開き、三本線と × も同じ長さと `--quick` で変わる。
- PC のアカウントメニュー、PC と SP の右端のメニューが開くと、トーストは幅と横位置を保ってメニュー下に移る。間隔は PC 12px、SP 8px。下への移動は 220 ms、復帰は 150 ms で、いずれも `--ease-out` を使う。動きを減らす設定では位置を即時に切り替える。Escape は開いているメニューを閉じ、通知は残す。
- 中央モーダルが開いている間は、幅 360px の通知をモーダル右端と画面右端の両方から 16px 以上離すため、必要な分だけ右へ移す。右への移動は 220ms、復帰は 150ms で、`--ease-out` を使う。動きを減らす設定では位置を即時に切り替える。SP の下部シートではヘッダー直下からシート上端までに完全に収まる通知を暗幕の上に新しい順で表示する。収まらない通知のタイマーは停止し、シートを閉じるか空きができたら、その時点の言語で再表示して残り時間を数える。
- 下部シートになる 767px 以下では、通知全体がシート上の空きに収まるかで表示を決める。
- PC・SP とも右端のメニューボタンの直左にアカウントの入口を置く。間隔は 640px 以上で 12px、639px 以下で 8px。未認証の SIGN IN は 96×40px の枠付きボタン。前回のセッションを記録した値は、読み込み中の枠幅にだけ使う。
- 認証済みのアバターはヘッダーで 40px、アカウントメニューと SP シートのアドレス行で 32px。公開ウォレットアドレスを NFKC で正規化し、小文字にした UTF-8 バイト列を `@metamask/jazzicon` の描画に使う。アバターの内側に `surface` の縁を 2px、外側に `outline` を 1px 付ける。Jazzicon の標準色はアバター内に限り使用する。ウォレットがないときは `secondary` の線で人のアイコンを表示する。
- 入金・抽選結果・抽選履歴・コイン詳細・SP のアカウントのシートは見出しを固定する。本文だけがスクロールし、主操作がある場合は下端に固定する。見出しの下スワイプは Sort & filter と同じ条件で閉じる。SP の抽選結果は全画面、その他は最大90dvh。
- Sort & filter は 639px 以下で全幅・最大 85dvh のシート、640px 以上で幅 320px・右上基準のポップオーバー。結果表示ボタンは Reset の右の残り幅を使い、下書きに応じた件数を表示して操作時に確定する。Reset は下書きを初期化し、✕・外側・Esc・下スワイプは破棄する。持ち手から高さの 25% 以上引くか、短く速く払うと閉じる。閉じる条件に届かないときは 200 ms で戻る。
- Gacha、Market、コイン詳細、Profile の文書内の移動では、新しい本文だけを動かす（[LUS-115](https://linear.app/luster-finance/issue/LUS-115)）。古い本文は消える動きを付けずにその場で外し、新旧を重ねない。ヘッダーと下タブは動かさず、フェードもしない。遅延は 0。
  - メニューの押下（PC のナビ、SP の下タブ、コイン詳細からの押下を含む）: メニュー間の戻る・進むを含め、新しい本文を `opacity` .4 → 1、400 ms、`ease` で表示する。本文全体のぼかしは、Linux の WebKit で描画が 1〜3 秒止まるため付けない。Gacha の固定抽選バーは本文の外に置き、スクロール復元中も下タブの直上に保ち、本文と同じ不透明度で表示する。View Transition の撮影はしない。選択中のタブは押した次の描画で移す。ページの内容を先読み済みなら押下と同時にフェードを始め、最初の画面から実物に差し替わる間もそのまま続ける。先読み前は骨組みを `opacity` 1 ですぐ出し、届いた本文にも動きを付けない。
  - コイン詳細から Market へは、ブラウザの「戻る」「進む」でも本文の「← Market」でも動きを付けない（[LUS-144](https://linear.app/luster-finance/issue/LUS-144)）。カードは最初のコマから `opacity` 1 で出し、横に動かさない。「戻る」は離れたときのスクロール位置、「← Market」は一覧の先頭に着く。文書内のメニューの押下は上記のとおり。
  - そのほかの Gacha・Market の一覧とコイン詳細の往復: PC はぼかしを使わず、120 ms の `--ease-out` で `opacity` .4 → 1。SP は下記の Market の新規 push を除き、戻る・進むも含めて動きを付けず、最初のコマから `opacity` 1 で表示する。PC・SP とも本文を横に動かさない。Profile とコイン詳細、コイン詳細どうしはフェード。
  - SP で Market からコイン詳細を通常の押下で新規に開くときだけ、新しい詳細の実 DOM をその場で `opacity` .4 → 1、200 ms の `--quick` で表示する。最初に見えるフレームから操作でき、動きを減らす設定では最初から不透明。Gacha 発と履歴の「戻る」「進む」には付けない。
  - コインの共有画像と拡大・縮小は使わない（LUS-105）。詳細の写真に独自のフェードは付けず、読み込み済みなら最初のコマから本文と同じ濃さで出す。
  - 動いている間も次の操作を受け付ける。次の移動や戻る・進むが来たら今の動きを打ち切る。メニュー入場の最初の120 msは従来どおり連打として扱い、その後の独立した操作は次の入場を開始する。
  - `target=_self` などの全文書の移動は、メニューの押下と「戻る」「進む」も含めて動きを付けず、すぐ切り替える。旧本文は重ねない。例外は Market からコイン詳細への新規 push だけで、PC・SP とも新しい詳細の実 DOM を 200 ms の `--quick` で `opacity` .4 → 1 とする。動きを減らす設定では、この例外も即時表示する。
- `prefers-reduced-motion: reduce`、View Transition に対応しないブラウザ、iOS のスワイプで戻ったとき（`popstate` の `hasUAVisualTransition`）は、画面の移動に動きを付けずすぐ切り替える。`prefers-reduced-motion: reduce` では、オーバーレイは開く 150 ms・閉じる 100 ms のフェードにする。ヘッダー右端のメニューは開閉とも 200 ms のフェードにし、三本線と × は回さずに切り替え、中央の線だけを 200 ms で薄くする。下スワイプと連続ローダーは使え、装飾の光は止める。

- **最近の抽選**：右から左へ一定の速さで流れるティッカー（[抽選の画面のルール](#抽選の画面のルール2026-12-11) の 7）。`prefers-reduced-motion: reduce` のときは止めた 1 行にする。
- **抽選の演出**（[LUS-223](https://linear.app/luster-finance/issue/LUS-223)）
  - 押すとパックが下端を軸に200msで1.03倍になり、署名済みの取引を保存して送信を始める。RPCの受付と署名から600msの早い方で、パックを480msで画面中央に移す。背景は280msで現れる。パックが半分以上隠れている時と再読み込み後は、上から落とす。ページを表示してから動きを始める。
  - 上半分を右へスワイプすると、切れ目が指について動く。パック全体をクリック、タップ、Enter、Spaceのどれかで開けると、自動で700msかけて裂ける。キーボードで選んだ時は、パックの箱から12px離れた位置に2pxの金色の枠を出す。
  - 結果の前に剥がすと白い光が上がり、パックが消えた後に900msでコインの位置へ下りる。白い光は2.4秒で息づき、10秒で粒を止め、4秒に落とす。10秒から閉じられる。閉じても同じ購入を再開できる。結果が届いたら、光の位置と大きさを引き継いで当選の演出へ進む。
  - 全画面で失敗が分かった時は、パックがあれば元の場所に戻し、剥がした後なら光を縮めてから背景を消す。戻った先のトーストに代金と次の操作を出す。
  - `prefers-reduced-motion: reduce`では出入りを220msのフェードにし、結果待ちはその場のパックの不透明度だけを変える。10秒で止め、コインが届いたらパックを薄くして結果へ進む。
- **当選の演出**：オーナーの言葉は「コインが出た後の音が雑魚過ぎる、もっと豪華な演出、パチンコのあたりの時位ドーパミン出る感じにして」（2026-12-23、[LUS-201](https://linear.app/luster-finance/issue/LUS-201)）。封が裂けてから結果へ移るまで、この画面だけは lp の Motion の控えめな動きの例外にする。ほかの画面には広げない。時刻と量は [fanfare.ts](../src/edition/pack-opening/fanfare.ts) の1つの表に置き、画面と音の両方がそこから読む。
  - 進み方は、昇格、タメ、衝突、ファンファーレ、余韻の5段。昇格で光が大きくなる回数は、Common 1、Scarce 2、Rare 3、Grail 4 で、上の等級ほど長く、強くする。Grail だけは衝突が2回あり、二撃目で名前を出す。
  - 光は上がるだけにする。上の等級になりそうだった、惜しかった、と見せる動きは作らない。
  - 昇格は、結果とコインの画像の両方がそろってから始める。そろうまでは、今の待機の光を続ける。
  - 主役は当たったコイン。降る金貨は模様のない円盤にし、画面の幅いっぱいに散らして、当たったコインの後ろを通す。等級の名前の周りでは、金貨も星も見せない。色は墨・金・白で、虹色は Grail の光の縁だけに使い、名前の後ろには回さない。
  - 揺らすのは舞台だけで、「Skip」と音のボタンは動かさない。画面全体が明るくなるのは 1 秒に 3 回まで、間は 400 ms 以上あける。
  - 「Skip」は演出のどこでも効く。コインが出た後なら、そのコインのまま結果へ移る。
  - 結果へは、画面に出ているコインの画像そのものを 400 ms でカードまで縮めて移す。その場で作った複製は読み込みを待つ間に消えるので使わない（[#285](https://github.com/luster-finance/web/issues/285)）。動きを減らす設定では位置も大きさも変えず、でき上がった結果の上にコインの画面を重ね、300 ms で薄くして切り替える。
  - 動かすのは `transform`、`opacity`、canvas だけ。遅い端末では粒の数だけを半分にし、時刻は変えない。
  - `prefers-reduced-motion: reduce` のときは、光、揺れ、粒、音、音のファイルの読み込みを、どれも使わない。

<!-- prettier-ignore-start -->

## Sound

音が鳴るのは、パックの開封の画面だけにする。

- **パックを剥がす音**：実際に包装を破く・開ける録音だけで作り、合成音や音程のある音を混ぜない（2026-12-23 オーナー決定）。
  - 時間ではなく、新しく剥がれた距離で鳴らす。ゆっくりなら「ピリ…ピリ…」、速ければ「ピリピリピリッ」と間隔が詰まり、大きく、明るくなる。
  - 指が止まったら 80 ms 以内に無音にする。戻す間と、一度剥がした所を通り直す間は鳴らさない。離して封が元に戻ったら、次はまた鳴らす。
  - 剥がし切った時に、最後の一裂きを 1 回だけ鳴らす。指、キーボードのどちらで開けても同じにする。
  - 直前の9回に使った音は選ばず、同じ音の繰り返しに聞こえないようにする。
- **当選の音**：最後の一裂きの尾に低いうなりを重ねて始め、画面の5段に合わせて鳴らす（2026-12-23 オーナー指示、[LUS-201](https://linear.app/luster-finance/issue/LUS-201)）。タメでは音を止め、画面にもボタンのほかは何も出さない。衝突をいちばん大きい音にする。
  - 旋律は自作の1つを育てる。Common は最初の2音、Scarce は3音、Rare は4音、Grail は全部と、一音上がった続き。既存の曲やパチンコの音に似せない。
  - いちばん大きい 400 ms のラウドネスは、Common -17、Scarce -16、Rare -14.5、Grail -13 LUFS を目安に、1 dB 以内にそろえる。300 Hz 未満を除いて測った衝突の 200 ms は、その後のファンファーレより 3 dB 以上大きくする。Grail の二撃目は、Rare の衝突より 2 dB 以上大きくする。モノラルやスマホのスピーカーでも、旋律と衝突が聞こえるようにする。
  - 衝突の音と画面のずれは 33 ms 以内。音が画面より遅れて届いたら、今の位置から 30 ms で立ち上げて合流する。
  - 「Skip」や音のオフでは 50 ms 以内に無音にし、結果へ移るときは 400 ms で消す。
- **大きさ**：出力の山は -3 dBFS 以下にし、音割れと、出だしや終わりのプツッという段差を作らない。
- **オフと消音**：音がオフのときと `prefers-reduced-motion: reduce` のときは、どの音も鳴らさず、音のファイルも読まない。端末の消音スイッチに従い、聴いている音楽は止めない。
- **読み込み**：剥がす音は 1 ファイル、100 KB 以下にし、パックを表示した後に読む。当選の音は、剥がす音を読み終えた後の指が動いていない間に、当たった等級の 1 本だけを読む。1 本 200 KB 以下、4 本で 500 KB 以下。読めないときは音なしで開封を進め、エラーは出さない。購入と署名は音を待たない。
- **素材**：個別ページで、CC0、または商用利用と再配布ができると確かめた録音だけを使う。出所、作者、ライセンス、確かめた人と日付は、[剥がす音](../src/edition/pack-opening/tear-sound/SOURCES.md)と[当選の音](../src/edition/pack-opening/reveal-sound/SOURCES.md)の記録に残す。

<!-- prettier-ignore-end -->

## Do's and Don'ts

- 1 画面で一番大事な情報 1 つと操作 1 つが、見てすぐわかるようにする。
- 後から届く値には、届いた後と同じ寸法のプレースホルダーを先に置く。
- 情報や文字を羅列するだけの画面にしない。
- 主要な操作の位置と画面の高さを、読み込み中・データ到着時・状態の切り替えで動かさない。
- 日本語・中国語（簡体字）・韓国語の表示のために web フォントを追加で読み込まない。
- 開閉にはトグルを使う。言語のグループ名は地球のアイコンで示す。
- 見慣れたアイコンで伝わる操作を、文字のボタンにしない。
- 画面ごとに次の一歩を決め、迷わず進めるようにする。
- 次の一歩を滞らせる情報を並べない。
- 案内は流れの中で短く見せ、飛ばせるようにする。ガチャの画面には案内と抽選の仕組みの入口を置かない。
- 長い説明文で圧倒しない。
- 抽選のボタンは「Draw now」だけにし、ボタンの中に価格や「Free」を書かない。
- 価格を選ぶ UI を置かず、1 回の価格は実際に払う代金を SOL で出す。
- 言語の選択肢は現在の言語を除く 3 つ。通貨は表示言語で決まる。
- インデックスの遅れや取得時刻を文字で出さない。
