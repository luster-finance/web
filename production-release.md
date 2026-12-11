# Item 329 · #32 の本番配信

2026年12月11日 12:58:41 JST に、[testnet.luster.finance](https://testnet.luster.finance/) の luster-testnet を検証済みのヘッダー修正版へ100%切り替えた。[リリース PR #35](https://github.com/luster-finance/web/pull/35)

| 項目 | 配信前 | 配信後 |
| --- | --- | --- |
| release/testnet-v3-8857e596 | 536fb310b0f3deb56ed95eb07dbe9668abc6b082 | 83165e0a93440fa4dd7fbbc2d87488adcf90b30c |
| Worker version | 0c46cbf2-6813-4440-8682-94c5fa5c86a0（復帰先） | 5aaf4d8c-d364-4b3a-b992-d258453d5037 |
| 通常トラフィック | 旧版100% | 新版100% |
| deployment ID | 84f38660-d43b-4d19-a737-8e3a10065d49 | 76097512-fceb-445c-b3df-30a354b579a7 |
| 読み込んだ CSS | NzhPa9NX.css | DOPt4qd6.css |

実行時の変更は src/style.css の767px以下のナビリンクと疑似要素だけ。配信前後のビルド済みCSSでもこの差分を確認した。残りの変更は対応するE2Eテスト2ファイルと package.json のテスト実行対象。13 binding（GA4の設定、secretの名前と型、D1、R2、ASSETSを含む）とruntime設定、ハンドラーを新旧で照合し、同じビルドの非公開ソースマップ346件を登録した。対象外のWorkerや契約は配信していない。

候補のversion tagは5642eb51c53e8612597db622c049e90ffce62c77。候補とマージ後のリリースコミットのGitツリーは同じ a82a1514831c1914a7850b71bf94ef64ae2c5cb3。固定検証したversionをそのまま100%にした。

workers.devの公開version URLは既存設定で無効。候補は通常配分0%で[本番ドメイン](https://testnet.luster.finance/)に登録し、同一オリジンの各検証リクエストに以下を付けて開いた。候補と配信後のCSSはビルド成果物とバイト単位で一致した（SHA-256 9bb66d39ba0e5154bcf77911b1aa2759bd52341565e99dcb9ae27c6553ba1086）。

```http
Cloudflare-Workers-Version-Overrides: luster-testnet="5aaf4d8c-d364-4b3a-b992-d258453d5037"
```

## 検証

- bun run check 合格（単体94件）。bun run deploy:dry 成功。ローカルE2Eは63件合格、実Googleタグのオフライン再生1件はfixture未指定でスキップ。[CI](https://github.com/luster-finance/web/actions/runs/48708532191)
- Linux Chromium 21件とWebKit 21件のヘッダー検査は、ローカル、固定候補、切替後の通常本番でいずれも合格。ゲストとテストウォレット接続時を含む。技術再レビューとPullfrogを確認し、未解決スレッド0件でマージした。[WebKitの指摘と結果](https://github.com/luster-finance/web/pull/35#discussion_r4882904526)
- 390・1440pxでMarket→Profile→Market、設定の言語切替と閉じる操作、trade-demo、/pay、/coins/07、/portfolioを確認した。通常操作の記録では配信前後ともconsole error、page error、HTTPエラーは0件。応答ドメインはtestnet.luster.financeとstatic.cloudflareinsights.comだった。Market・Profileの低速・キャッシュ無効計測は390・1440pxとも配信前後のlayout shiftが0件だった。

## ヘッダーの実測

| 表示条件 | 配信前 | 配信後 |
| --- | --- | --- |
| 360・390px 英語 | Market幅57.8px、左右4px | 幅85.8px、左右18px |
| 360・390px 中国語・韓国語 | Market幅44px | 幅70px。両リンクの左右は中国語18〜20px、韓国語18〜22px |
| 360px 日本語 | 左右4px | 左右5.2〜5.5px |
| 390px 日本語 | 左右4px | 左右12.8〜12.9px |
| 1440px 英語 | 両リンク96×35px | 同寸 |
| 320px 日本語 | 右端が18.7pxはみ出す | 2.7px、部品の重なり0件 |

360・390pxは4言語とも1行で収まり、操作要素の重なりは0件。固定候補と配信後の全10条件で実測値が一致した。[配信前](before.json)・[固定候補](candidate.json)・[配信後](production.json)

![英語360pxの本番配信前後](after-360-en.png)

[日本語360px](after-360-ja.png)・[英語390px](after-390-en.png)・[日本語390px](after-390-ja.png)・[1440px](after-1440-en.png)・[日本語320px](after-320-ja.png)

## 残件

320px日本語の右端2.7pxと、上流RPCの429・403を記録したindex更新の断続的な502が残る。後者は切替前の通常配信でも再現し、旧版・候補は同じindex状態を返した。切替後の直接アクセスでは、/payのrefreshが200、/coins/07では自動refreshが発生せず、両方のダイアログが開いた。[旧版と候補の追加検証](README.md#refresh-の追加確認)・[配信後の直接アクセス](production-direct-refresh.json)
