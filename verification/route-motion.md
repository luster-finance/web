# 固定プレビューのメニュー回帰

公開版と同じGit treeの固定版 183c7076 と、PR #72 の固定版 94cd0d59（3577cf983f0ba55d9a3f1fb4630a48912b615cec）で、各版に対応する既存の route-motion.spec.ts を実行。各版とも92件成功、モバイル専用の2ケースはデスクトップ2環境で計4件対象外。失敗と再試行成功は0件。

| 環境 | 基準 成功 / 対象外 | 候補 成功 / 対象外 |
| --- | ---: | ---: |
| Chromium PC1440×900 | 22 / 2 | 22 / 2 |
| WebKit PC1440×900 | 22 / 2 | 22 / 2 |
| Chromium SP390×844 | 24 / 0 | 24 / 0 |
| WebKit SP390×844 | 24 / 0 | 24 / 0 |

全メニュー、連打・割り込み、詳細からの切替、Back / Forward、reduced motion、スクロール復元、フォーカス、固定ナビ・ガチャの抽選バーを検証。ケースごとの結果は [基準TSV](route-motion-before.tsv)・[候補TSV](route-motion-after.tsv)。

各版の4環境で、ガチャを900pxスクロールしてMarketに移動し、履歴で戻った。Marketは先頭、ガチャは900pxに復元し、フォーカスは本文。URLのドメインと文書は同じ。SPのガチャ復帰時の抽選バーは x=0、y=716、幅390、高さ72px。生のDOM矩形、URL、フォーカス、スクロールは [基準](deep-before.json)・[候補](deep-after.json) を参照。
