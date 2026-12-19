# LUS-132 最近の排出ティッカー

基準はリリースの `62b403dec50332370aacaf2511e1109d83471b53`。配信は `e5553b18-a4bb-4f37-83b9-a42dbb159fda`、v63、`lus121-62b403d-next`、100%。候補は `f06ef5b75436ffb2cc8315f7d88e7f247cea7e55`。

[固定プレビュー](https://9076d3e9-luster-web-pr-preview.yamadaasuma.workers.dev/?coin=62&lang=en) は候補の完全 SHA と版 `9076d3e9-063d-4ac0-ba98-ab3b0b650e0f` を返す。Chromium PC と WebKit SP で本文、直リンク、排出カードのタップ、シート開閉、メニュー、Gacha、Market、コインページの3タブ、Profile、Trade demo まで操作した。ページ例外、console error、同一オリジン 4xx/5xx は両ブラウザーで0件。遷移したページはすべて固定プレビューのオリジン。 [リクエストと操作結果](preview/report.json)

[旧版の回帰試験](logs/red.log) は3回とも、カードが消えたフレームで残ったカードの移動量が予定より約0.344px小さく失敗した。 [修正版の回帰試験](logs/green.log) は3回成功した。

マッチした位相で DOM 削除・時刻変更を個別に適用した。混在幅では削除のみと実際の循環でそれぞれ同じ CLS 0.01679056 を記録。時刻だけを戻す条件と、操作なしの条件では CLS は0。固定幅は実際の循環でも幾何上のずれが0だが CLS 0.01608230 が出た。クリップ境界をまたぐ可変幅では約0.344px の差と CLS の両方を観測。 [前後矩形・時刻・DOM 変化](probe/)

Linux ARM64 の計器付き基準は3/5で CLS 0.016178881875968644。#72 候補は0/5。試行数から発生率の差は判断しない。GitHub x64 の `li#.` に対する完全な要素同定は未確認。別条件の macOS ARM64 の単独基準では1/1で CLS 0.016886413153343365 と `li#.`。 [既存の全順序比較・生証跡](https://github.com/luster-finance/web/tree/794055f09dbfe53f419f8cffad57b3fb6cb0e09e/cold)

[判断記録](decisions.tsv)
