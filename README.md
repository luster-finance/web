# LUS-132 最近の排出ティッカー

基準はリリースの `62b403dec50332370aacaf2511e1109d83471b53`。配信は `e5553b18-a4bb-4f37-83b9-a42dbb159fda`、v63、`lus121-62b403d-next`、100%。候補は `f06ef5b75436ffb2cc8315f7d88e7f247cea7e55`。

[固定プレビュー](https://9076d3e9-luster-web-pr-preview.yamadaasuma.workers.dev/?coin=62&lang=en) は候補の完全 SHA と版 `9076d3e9-063d-4ac0-ba98-ab3b0b650e0f` を返す。Chromium PC と WebKit SP で本文、直リンク、排出カードのタップ、シート開閉、メニュー、Gacha、Market、コインページの3タブ、Profile、Trade demo まで操作した。ページ例外、console error、同一オリジン 4xx/5xx は両ブラウザーで0件。遷移したページはすべて固定プレビューのオリジン。 [リクエストと操作結果](preview/report.json)

[旧版の回帰試験](logs/red.log) は3回とも、カードが消えたフレームで残ったカードの移動量が予定より約0.344px小さく失敗した。 [修正版の回帰試験](logs/green.log) は3回成功した。

マッチした位相で DOM 削除・時刻変更を個別に適用した。混在幅では削除のみと実際の循環でそれぞれ同じ CLS 0.01679056 を記録。時刻だけを戻す条件と、操作なしの条件では CLS は0。固定幅は実際の循環でも幾何上のずれが0だが CLS 0.01608230 が出た。クリップ境界をまたぐ可変幅では約0.344px の差と CLS の両方を観測。 [前後矩形・時刻・DOM 変化](probe/)

Linux ARM64 の計器付き基準は3/5で CLS 0.016178881875968644。#72 候補は0/5。試行数から発生率の差は判断しない。GitHub x64 の `li#.` に対する完全な要素同定は未確認。別条件の macOS ARM64 の単独基準では1/1で CLS 0.016886413153343365 と `li#.`。 [既存の全順序比較・生証跡](https://github.com/luster-finance/web/tree/794055f09dbfe53f419f8cffad57b3fb6cb0e09e/cold)

[判断記録](decisions.tsv)

## 本番ビルドの冷キャッシュ比較

macOS 27.4 ARM64、Playwright 1.65.2、Node 26.15.0、Bun 1.4.4、Wrangler 4.172.1。両版ともローカルの Vite preview で本番 Worker を配信。新しいコンテキストと fixture の3カードを使用し、開いたシートの背後で最初に先頭カードが外れる前後を採取した。Chromium はキャッシュを無効化し、RTT 150ms、下り1.6 Mibit/s、上り750 Kibit/s、CPU4倍。WebKit は同じリクエスト遅延150msを両版に適用。WebKit の帯域、CPU 減速、Layout Instability API の値は未測定。表の CLS は観測窓で入力由来を除いたエントリの合計。 [環境](comparison/environment.txt) · [全試行TSV](comparison/frames.tsv) · [動画と同条件の生矩形](comparison/recorded)

| ブラウザー・画面 | 前後の試行数 | CLS 前 → 後 | 残ったカードの期待移動量からの最大誤差 前 → 後 |
| --- | ---: | ---: | ---: |
| Chromium 159.0.8154.6、390×844 | 各3 | 0.01679056、0.01679056、0 → 0、0、0 | 0.34376px → 0.00004px 以下 |
| Chromium 159.0.8154.6、1440×900 | 各1 | 0.00580423 → 0 | 0.34375px → 0.00010px 以下 |
| WebKit 27.2、390×844 | 各1 | 未測定 | 0.34377px → 0.00002px 以下 |
| WebKit 27.2、1440×900 | 各1 | 未測定 | 0.34377px → 0.00001px 以下 |

Chromium SP の第1試行では、基準版の左でクリップされる2枚目の可視矩形が `[16, 558.969, 239.337, 52]` → `[16, 558.969, 239.013, 52]`。フレーム時刻上の移動量 0.668px に対して見えた右端は0.324px移動した。候補は同じ条件で `[16, 558.969, 239.332, 52]` → `[16, 558.969, 238.664, 52]` と0.668px移動。ブラウザーが基準版で CLS に記録した [source の矩形](comparison/chromium-sp-before-1.json) は実測矩形と区別した。基準版の発生率を推定できる試行数ではない。

比較動画は左が変更前、右が変更後。シートを閉じたあとの通常表示まで収録した。 [Chromium SP](videos/chromium-sp.mp4) · [Chromium PC](videos/chromium-pc.mp4) · [WebKit SP](videos/webkit-sp.mp4) · [WebKit PC](videos/webkit-pc.mp4)。 [比較画像](stills/)

## 既存テスト

- macOS ARM64 の既存390px直リンク試験は候補3/3成功、全試行で CLS 0.0000。候補は既存試験に LayoutShift 要素が報告されなかった。別走の基準の `li#.` の完全な要素同定は未確認。 [基準ログ](logs/baseline-macos-direct.log) · [候補ログ](logs/candidate-macos-direct.log)
- 通常ビルドの CI 主順序、1ワーカーは119成功、21対象外。追加の WebKit SP で通常のティッカー、直リンク背後の循環、低モーションを実行し3件成功。 [主順序ログ](logs/candidate-primary.log) · [WebKit](logs/target-webkit.log)
- macOS の `sort-filter.spec.ts` は39成功、5対象外、1失敗。失敗は Market 到達直後にコインを押したときに遷移が ready になるかを待つ既存試験。基準と候補で同じ実ブラウザー対照を取り、メニューの入場から0ms・16.6msの早い押下では両版で遷移を中断し、入場後の押下では両版で View Transition が ready になった。 [既存試験](logs/candidate-sort-filter.log) · [両版の対照](logs/menu-control.log)
- [PR用の固定プレビュー](https://ead15850-luster-web-pr-preview.yamadaasuma.workers.dev/?coin=62&lang=en) も同じ完全SHA、版 `ead15850-e5d0-4647-a468-e8ead7275ab4` で照合。主要経路の本文、ドメイン、コンソールを再確認した。 [操作記録](preview/pr-73-report.json)

ハンバーガーメニューの開閉は、WebKit SP の PR 用固定プレビューで実際のボタンを操作し、言語トリガーの表示と Escape で閉じることを再確認した。 [固定プレビューのメニュー](preview/pr-73-webkit-hamburger.png) · [WebKit SP 前後](stills/webkit-sp-menu-compare.png) · [Chromium SP 前後](stills/chromium-sp-menu-compare.png)

同じ本番ビルドの manifest と Worker を使った wallet-shell・navigation・route-motion は141成功、5対象外。 [1ワーカーの実行ログ](logs/candidate-navigation-exact.log)

同じ本番ビルドを使った opening・pack-submission・auth-header は Chromium と WebKit の4プロジェクトを1ワーカーで実行し、149成功、15対象外。 [実行ログ](logs/candidate-design.log)
