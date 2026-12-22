# コインの公開 JSON と画像

次に発行するコイン100枚の情報と画像を `/inventory/` で配信する。gacha プログラムがこの URL をコインに記録する。
今の画面が読むのは、発行済みの [V3](inventory-v3.md) の情報だけである。

| ファイル       | URL                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------- |
| コレクション   | `https://testnet.luster.finance/inventory/collection.json`                               |
| コイン 1〜99番 | `https://testnet.luster.finance/inventory/NN.json` (2桁の番号、`01.json` から `99.json`) |
| コイン 100番   | `https://testnet.luster.finance/inventory/100.json`                                      |
| 画像           | `https://testnet.luster.finance/inventory/images/<絵柄>.webp`                            |

## 項目

1枚ずつ独立した NFT として扱う。番号はファイル名と `external_url` の `/coins/NN` だけに使い、名前、説明、属性には入れない。
名前、説明、属性、画像のファイル名には世代名も入れない。

| 項目                  | 値                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `schema`              | `luster.demo-coin`                                                                                                                  |
| コレクションの `name` | `Luster Coin Pack`。画面のパック名と同じ                                                                                            |
| コインの `name`       | `<発行所> <絵柄>`。例: `Theron Owl`。100枚で重複せず、契約の上限の64バイトに収める                                                  |
| `description`         | 架空のデモで、価値がなく、販売しないと書く。発行済みか、誰が持つかは書かない                                                        |
| `attributes`          | `Edition` は `Luster Coin Pack`、`Status` は `Fictional demo coin`。`Serial` はない。ほかは [V3](inventory-v3.md#asset-json) と同じ |
| `image`               | V3 の同じ番号と同じ絵柄。10種類を10枚ずつ使い、ファイルは V3 の複製                                                                 |

## 変更しない理由

コインを発行すると、JSON の SHA-256 をまとめた在庫のハッシュが契約に固定される。発行後は改行や空白が変わるだけでも照合に失敗する。
`tests/inventory.sha256` に V3 を含む全ファイルのハッシュを固定し、追加、削除、変更があれば `tests/inventory.test.ts` が失敗する。
同じ試験で、発行前に contracts の `scripts/gacha-devnet.ts` が調べる条件も確かめる。整形と lint の対象からは外している。

JSON は `bun scripts/inventory.ts` が作る。既にあるファイルと内容が違うと、書き換えずに止まる。
発行前に直す場合だけ、対象のファイルを消して作り直し、ハッシュの一覧も更新する。発行後はどちらも変えない。
