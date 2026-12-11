# Demo Collection metadata (schema `luster.demo-coin`)

For newly issued physical coins, see the [physical coin metadata guide](coin-metadata.md).

Descriptions state only static facts (entry N of 100, fictional, Devnet). Whether a coin is minted, in escrow or
owned is never written here: the gallery reads that from the live index.

The **Luster Demo Edition** catalogue contains 100 coins. The table lists the URI each newly seeded asset receives. Previously issued NFTs retain their original on-chain URI. The build extracts their 101 JSON files and 11 images from `assets/published-inventory.tar.gz`, taken from web commit `ab2ee39c308d27ef09bbde4ec491aaaa29fd7150`. Serving those bytes requires only the Worker's static assets.

| File               | URL                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------ |
| Collection         | `https://testnet.luster.finance/inventory/collection.json`                           |
| Asset, serial 1–99 | `https://testnet.luster.finance/inventory/NN.json` (two digits, `01.json`…`99.json`) |
| Asset, serial 100  | `https://testnet.luster.finance/inventory/100.json`                                  |
| Images             | `https://testnet.luster.finance/inventory/images/<design>.webp`                      |

The on-chain asset `name` must equal the JSON `name`. Source of truth: `src/inventory/metadata.ts`;
`bun scripts/inventory.ts` writes the files and refuses to change a published file (`FORCE=1` only before mint).

## Asset JSON

Metaplex token-metadata standard fields (`name`, `symbol` = `LDEMO`, `description`, `image`, `external_url`,
`properties.files`) plus `schema: "luster.demo-coin"` and these attributes, all always present:

| trait_type   | Example                     | Notes                                                                                                                                                                                                                       |
| ------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Serial       | `100`                       | integer 1–100, unique; equals the asset PDA seed `[b"coin", u8 serial]`                                                                                                                                                     |
| Edition      | `Demo`                      |                                                                                                                                                                                                                             |
| Design       | `Lion Helm`                 | one of 10 designs, 10 serials each (1–10 Owl, 11–20 Laureate, 21–30 Square Cash, 31–40 Twin Pillars, 41–50 Open Origin, 51–60 Dolphin Nymph, 61–70 Dragon Rider, 71–80 Mandorla Ducat, 81–90 Orb Solidus, 91–100 Lion Helm) |
| Issuer       | `Olynthra Mint (fictional)` | every mint is imaginary                                                                                                                                                                                                     |
| Culture      | `Macedonian style`          | the historical style the design is inspired by                                                                                                                                                                              |
| Period       | `4th century BC style`      |                                                                                                                                                                                                                             |
| Denomination | `Tetradrachm`               |                                                                                                                                                                                                                             |
| Metal        | `Silver`                    |                                                                                                                                                                                                                             |
| Motif        | `Head in a lion-skin helm`  |                                                                                                                                                                                                                             |
| Status       | `Fictional demo coin`       |                                                                                                                                                                                                                             |

Names are `<Mint> <Design> #NN`, for example `Theron Owl #01`, `Olynthra Lion Helm #100`.
