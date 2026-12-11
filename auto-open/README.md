# LUS-81 承認後の自動開封とウォレット表示

左がDesign LeadのItem 349で撮影した旧版 c455b8f、右が今回の固定版 486cbbc。表示例では署名・送金は発生しません。

| 状態 | 1440×900 | 390×844 | 390×700 |
|---|---|---|---|
| 入金ボタン・コピーアイコン | [画像](deposit-1440x900.webp) | [画像](deposit-390x844.webp) | [画像](deposit-390x700.webp) |
| コピー成功・チェック | [画像](copied-1440x900.webp) | [画像](copied-390x844.webp) | [画像](copied-390x700.webp) |
| コピー権限拒否・全文選択（新候補のみ） | [画像](denied-1440x900.webp) | [画像](denied-390x844.webp) | [画像](denied-390x700.webp) |
| 承認直後・受領待ち | [画像](sealed-1440x900.webp) | [画像](sealed-390x844.webp) | [画像](sealed-390x700.webp) |
| 開封動画 | [画像](opening-1440x900.webp) | [画像](opening-390x844.webp) | [画像](opening-390x700.webp) |
| 結果・Proof | [画像](result-1440x900.webp) | [画像](result-390x844.webp) | [画像](result-390x700.webp) |
| 残高ありのガチャパネルとヘッダー | [画像](funded-1440x900.webp) | [画像](funded-390x844.webp) | [画像](funded-390x700.webp) |
| Profile履歴のtier・表示価格 | [画像](history-1440x900.webp) | [画像](history-390x844.webp) | [画像](history-390x700.webp) |

## 通常版のローカル台帳

各ブラウザが独立したテスト台帳を使用。署名拒否、再試行、署名未着で期限前の再読み込み、同一予約IDでの期限後の再承認、確定前の再読み込みを経て受領。インデックスが503のままでも、受領・ORAO・所有者の検証後に動画が自動再生され、終了時に結果を表示しました。動画に進むタップと結果に進むタップはどちらも0回です。

| ブラウザ | 抽選された個体 | 動画の最大再生位置 | 台帳上の予約 / 確定 | 証跡 |
|---|---:|---:|---:|---|
| chromium | #53 | 7.00 秒 | 1 / 1 | [動画・結果](local-chromium.webp) · [受領記録](local-chromium.json) |
| webkit | #02 | 7.00 秒 | 1 / 1 | [動画・結果](local-webkit.webp) · [受領記録](local-webkit.json) |

[3サイズのコピー内容・選択状態・外部リクエスト検査](screen-proof.json)
