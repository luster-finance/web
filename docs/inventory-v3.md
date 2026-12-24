# Edition V3 metadata (schema `luster.demo-coin/1`)

Descriptions state only static facts (entry N of 100, fictional, Devnet). Whether a coin is minted, in escrow or
owned is never written here: the gallery reads that from the live index.

100 pre-minted Metaplex Core assets in the collection **Luster Demo Edition V3** on Solana Devnet.
Each asset's on-chain `uri` points at a static JSON file served by this site:

| File               | URL                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------- |
| Collection         | `https://testnet.luster.finance/inventory/v3/collection.json`                           |
| Asset, serial 1–99 | `https://testnet.luster.finance/inventory/v3/NN.json` (two digits, `01.json`…`99.json`) |
| Asset, serial 100  | `https://testnet.luster.finance/inventory/v3/100.json`                                  |
| Images             | `https://testnet.luster.finance/inventory/v3/images/<design>.webp`                      |

The on-chain asset `name` must equal the JSON `name`. These files are frozen and have no generator: issued coins
keep pointing at these URLs, and the inventory hash sealed on chain covers every asset JSON. Do not edit, move,
redirect or delete them. `tests/inventory.test.ts` fails when any byte changes. The coins issued by the current program
are documented in [inventory.md](inventory.md).

## Asset JSON

Metaplex token-metadata standard fields (`name`, `symbol` = `LDEMO`, `description`, `image`, `external_url`,
`properties.files`) plus `schema: "luster.demo-coin/1"` and these attributes, all always present:

| trait_type   | Example                     | Notes                                                                                                                                                                                                                       |
| ------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Serial       | `100`                       | integer 1–100, unique; equals the asset PDA seed `[b"coin", u8 serial]`                                                                                                                                                     |
| Edition      | `V3`                        |                                                                                                                                                                                                                             |
| Design       | `Lion Helm`                 | one of 10 designs, 10 serials each (1–10 Owl, 11–20 Laureate, 21–30 Square Cash, 31–40 Twin Pillars, 41–50 Open Origin, 51–60 Dolphin Nymph, 61–70 Dragon Rider, 71–80 Mandorla Ducat, 81–90 Orb Solidus, 91–100 Lion Helm) |
| Issuer       | `Olynthra Mint (fictional)` | every mint is imaginary                                                                                                                                                                                                     |
| Culture      | `Macedonian style`          | the historical style the design is inspired by                                                                                                                                                                              |
| Period       | `4th century BC style`      |                                                                                                                                                                                                                             |
| Denomination | `Tetradrachm`               |                                                                                                                                                                                                                             |
| Metal        | `Silver`                    |                                                                                                                                                                                                                             |
| Motif        | `Head in a lion-skin helm`  |                                                                                                                                                                                                                             |
| Status       | `Fictional demo coin`       |                                                                                                                                                                                                                             |

Names are `<Mint> <Design> #NN`, for example `Theron Owl #01`, `Olynthra Lion Helm #100`.
