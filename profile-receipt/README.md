# 抽選後のトップとProfile履歴

左は c00123a、右は e04cb6c。同じサイズでDraw Free → Approveから開始し、動画終了後に結果のProofの受領証明URLを控えました。Profileは履歴専用リンクを使用せず、実際に抽選したセッションのナビゲーションから開いています。

| 操作 | 1440×900 | 390×844 | 390×700 |
|---|---|---|---|
| 結果を閉じる | [前後画像](closed-1440x900.webp) | [前後画像](closed-390x844.webp) | [前後画像](closed-390x700.webp) |
| トップを再読み込み | [前後画像](reload-1440x900.webp) | [前後画像](reload-390x844.webp) | [前後画像](reload-390x700.webp) |
| Marketからトップに戻る | [前後画像](market-return-1440x900.webp) | [前後画像](market-return-390x844.webp) | [前後画像](market-return-390x700.webp) |
| ProfileのPulls行を選び、Proofを開く | [前後画像](profile-proof-1440x900.webp) | [前後画像](profile-proof-390x844.webp) | [前後画像](profile-proof-390x700.webp) |

修正前はトップにDetailsが1件残り、履歴行では個別コインのProofが開いて抽選の受領証明を再表示できませんでした。修正後はトップのDetailsが0件になり、履歴のProofのURLは抽選時と一致しました。[変更前の観測](before.json) ・ [変更後の観測](after.json)

## 通常版のローカル台帳

署名の取消・未着と期限切れ・再読み込みを経た同一の予約で受領。インデックス503でも7秒の動画から追加タップ0回で結果に進みました。Profileの履歴から同じ台帳の受領証明を表示できました。

| ブラウザ | 受領した個体 | 結果画面と履歴のProof | 台帳記録 |
|---|---:|---|---|
| chromium | #71 | [画像](local-chromium.webp) | [受領証明・署名回数](local-chromium.json) |
| webkit | #41 | [画像](local-webkit.webp) | [受領証明・署名回数](local-webkit.json) |

[画面E2Eの結果](browser-tests.txt) ・ [必須CI](https://github.com/luster-finance/web/actions/runs/48734540565)
