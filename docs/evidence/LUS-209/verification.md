# LUS-209の検証

## 原因

A。最初のfinalized読み取りではチケットもECVRFレコードも未取得。次の読み取りで取得できたチケットは3件ともIDLの`TicketState.Won`で、SDKは同じ読み取りで購入と精算の両方を取得した。失敗時の画像3枚には開封パックと`Swipe right to open`、`Open`、`Skip`が写っている。

| trace     | `Checking purchase…`を確認 (JST) | チケット未取得の応答 (JST) | `Won`の応答 (JST) | 購入 → 精算スロット       | `Drawing your coin…`の待機失敗 (JST) |
| --------- | -------------------------------- | -------------------------- | ----------------- | ------------------------- | ------------------------------------ |
| 1-results | 08:11:48.714                     | 08:11:48.551               | 08:11:51.481      | 536385532 → 536385540 (8) | 08:13:18.737                         |
| 3-results | 10:17:10.322                     | 10:17:10.433               | 10:17:13.390      | 536416894 → 536416901 (7) | 10:18:40.338                         |
| 4-results | 08:21:09.537                     | 08:21:09.423               | 08:21:12.352      | 536387867 → 536387876 (9) | 08:22:39.555                         |

`trace.zip`内の`test.trace`と`1-trace.network`から時刻を取得した。応答時刻はPlaywrightの要求時刻に所要時間を加えた値。`getMultipleAccounts`のfinalized応答のチケットをIDLに沿って読み、列挙値`Won`を確認した。`getTransaction`の応答から購入・精算スロットを確認した。開始点の違うtrace間はJSTで表記した。

`src/gacha/purchase-chain.ts:276`はfinalizedのチケットとレコードを読み、チケットなしなら`:281-282`から`:252-259`の`sent`を返す。`:294-296`の未精算なら`drawing`。精算済みなら`:308-315`で`delivered`を返す。`src/gacha/purchase.ts:247-249`は読み取りの`stage`だけを反映し、`:269-271`の受領処理は状態を解いて開封に渡す。`src/gacha/purchase-view.ts:64-65,93-109`でボタンのラベルを選び、`src/edition/market.ts:361-375`で開封を始める。

対象外の2-resultsは調査に使用していない。元の記録は読み取りのみ。

## 修正前の再現

読み取り専用PRプレビューの速い精算をChromiumで再現した。パックが開いた画面で旧試験が次の出力とともに失敗した。

```text
Error: expect(locator).toHaveText(expected) failed
Expected: "Drawing your coin…"
Received: "Draw now"
Timeout:  90000ms
1 failed
```

## 修正後の出力

コミット`e079e4b5631d12553ac23bf35dd79a208bd91411`のdesktop-chromium。期待と逆のケースは、試験ヘルパーがすぐに失敗を返し、署名・チケット・段階の記録を残すことを確認した。

```text
[1/6] purchase evidence reports fast settlement
[2/6] purchase evidence reports slow settlement
[3/6] purchase evidence reports a refund
[4/6] purchase evidence reports an unexpected refund
[5/6] purchase evidence reports an unexpected win
[6/6] preview renders Gacha, Market, a coin, Profile and trade demo
6 passed (51.3s)
```

- 速い精算。`outcome`は`won`、`times.drawing`は`null`。`Skip`から`Proof`まで確認し、`purchase.json`を保存した。
- 遅い精算。`outcome`は`won`、`times.drawing`は`2026-12-24T03:18:36.191Z`。速い場合と同じ受領検証を通った。
- 返金。`outcome`は`refunded`。支払額と返金額は120,000 lamportで、押してから表示まで7.875秒だった。当選固有の項目は`null`。
- 期待と逆の2件。`purchase.json`は出力されず、`purchase-failure.json`に購入署名、チケット、実際の結果、画面に出た進行段階が残った。

## プレビューのブラウザー確認

`http://127.0.0.1:54209`の隔離PRプレビューでGacha、Market、コイン詳細、Profile、Trade demoの本文、ページタイトル、最終URLを確認した。ブラウザーのconsole警告・エラー、ページ例外、遮断された外部要求は0件だった。[Gachaの画像](gacha-preview.png)

実取引の根拠は保存済みtrace。更新した試験での本物の購入と返金は未実施。
