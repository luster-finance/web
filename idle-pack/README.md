# 結果を閉じた後のパック表示

左は486cbbc、右はc00123a。両版とも専用プレビューの「Draw Free」→「Approve」から入り、自動再生を最後まで待って結果を閉じました。履歴は抽選で保存した受領1件を読み出しています。

| 確認箇所 | 1440×900 | 390×844 | 390×700 |
|---|---|---|---|
| 結果を閉じた直後 | [比較画像](closed-1440x900.webp) | [比較画像](closed-390x844.webp) | [比較画像](closed-390x700.webp) |
| 再読み込み | [比較画像](reload-1440x900.webp) | [比較画像](reload-390x844.webp) | [比較画像](reload-390x700.webp) |
| Marketを開き、ヘッダーからトップへ復帰 | [比較画像](market-return-1440x900.webp) | [比較画像](market-return-390x844.webp) | [比較画像](market-return-390x700.webp) |
| Detailsから同じ受領証明を再表示 | [比較画像](proof-1440x900.webp) | [比較画像](proof-390x844.webp) | [比較画像](proof-390x700.webp) |
| ProfileのPullsで保存した1枚を確認 | [比較画像](history-1440x900.webp) | [比較画像](history-390x844.webp) | [比較画像](history-390x700.webp) |

## 通常版のローカル抽選

独立した2つのローカル台帳で最初の署名を取り消し、再試行時の送信を欠落させ、期限前と予約成立後に再読み込みしました。インデックス503のまま署名者・予約・ORAO・Core所有者を照合。7秒の開封動画が追加タップ0回で終了した後に、結果とパックをそれぞれ撮影しました。結果を閉じて再読み込みし、Marketから戻った後も同じ受領証明を開けました。

| ブラウザ | 受領コイン | 台帳の予約 / 確定 | 証跡 |
|---|---:|---:|---|
| chromium | #59 | 1 / 1 | [結果とパック](local-chromium.webp) ・ [署名回数と受領記録](local-chromium.json) |
| webkit | #87 | 1 / 1 | [結果とパック](local-webkit.webp) ・ [署名回数と受領記録](local-webkit.json) |

[旧版で失敗したE2E](before-test.txt) ・ [修正後に成功した固定版E2E](after-test.txt) ・ [変更前の表示](before.json) ・ [変更後の表示](after.json)
