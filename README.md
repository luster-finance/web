# LUS-121 メニュー遷移
基準は e06313c1725529a198662b958c0d48434a4c7640、CSS 実装は e0bc7d84d24118d202bdf2a5bd4c080df4fdc56b。ローカル Worker は各コミットの PR プレビュー用の固定データを使用。

videos/ の比較は左が基準、右が製品候補。左上のマーカーが押下ごとに切り替わる。25fps の録画で入力フレームを揃え、各操作の前後 1.2 秒を収録した。再生順は Gacha → Market → Profile → Market → Gacha → Profile → Gacha。smoke/ は PC1440 Chromium と SP390 WebKit の主要導線の見出し・URL・コンソール・スクリーンショット。

measurements/ の試作ファイルは、実装を選んだ時点の測定である。probe は基準と document API、scoped-probe は Chromium の Element API、comparison と quiet は基準、並行 document API、指定 CSS の各条件 30 操作。quiet は非表示側を凍結する比較で、CLS が増えた。webkit-comparison は速度制限なしの参考値で、WebKit は layout-shift を公開していない。実機 iPhone はオフライン。
