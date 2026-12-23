// Edition V3: 100 Metaplex Core assets, pre-minted into escrow on Solana Devnet, handed out whole, one per draw.
// This file describes their public metadata (schema `luster.demo-coin/1`, see docs/inventory-v3.md). The
// on-chain asset URIs point at public/inventory/v3/*.json, which are frozen: no script writes them.
// scripts/inventory.ts builds the next coins' metadata (docs/inventory.md) from the same designs.
export const ORIGIN = "https://testnet.luster.finance"
export const SCHEMA = "luster.demo-coin/1"
export const EDITION = "V3"
export const SYMBOL = "LDEMO"
export const SIZE = 100
export const COLLECTION_NAME = "Luster Demo Edition V3"
// The pack's name on every screen and in every language (owner, 2026-12-11). Data identifiers above keep theirs.
export const PACK_NAME = "Luster Coin Pack"

// Ten designs of ten coins each. Every coin, mint, issuer and date is fictional; the styles are only inspired
// by historical coinage. Images are illustrative macro photographs from the Luster brand library.
export const designs = [
  {
    id: "owl",
    name: "Owl",
    culture: "Classical Greek style",
    period: "5th century BC style",
    denomination: "Tetradrachm",
    metal: "Silver",
    motif: "Owl with olive sprig",
    image: "owl.webp",
    mints: [
      "Theron",
      "Myrsa",
      "Kallira",
      "Avenor",
      "Pellos",
      "Iraklia",
      "Selymna",
      "Doros",
      "Thaleia",
      "Korvia",
    ],
  },
  {
    id: "laureate",
    name: "Laureate",
    culture: "Imperial Roman style",
    period: "1st century style",
    denomination: "Aureus",
    metal: "Gold",
    motif: "Laurel-crowned bust",
    image: "laureate.webp",
    mints: [
      "Varenna",
      "Castorin",
      "Lucerna",
      "Aquilon",
      "Tiberra",
      "Marcena",
      "Valdora",
      "Corvanum",
      "Ostrina",
      "Severa",
    ],
  },
  {
    id: "square",
    name: "Square Cash",
    culture: "Edo Japanese style",
    period: "17th century style",
    denomination: "One mon",
    metal: "Copper",
    motif: "Square hole with four-character legend",
    image: "square.webp",
    mints: [
      "Seiran",
      "Kazemori",
      "Hoshino",
      "Tsukiha",
      "Minase",
      "Akeno",
      "Yukishiro",
      "Kurenai",
      "Asagiri",
      "Hanabusa",
    ],
  },
  {
    id: "pillars",
    name: "Twin Pillars",
    culture: "Colonial Spanish style",
    period: "18th century style",
    denomination: "Eight reales",
    metal: "Silver",
    motif: "Twin pillars over two hemispheres",
    image: "pillars.webp",
    mints: [
      "Puerto Alba",
      "Santa Rena",
      "Valcarra",
      "Miravel",
      "Costa Ornia",
      "Lunares",
      "Torreblanca",
      "Esmerada",
      "Rio Celeste",
      "Almadena",
    ],
  },
  {
    id: "kaiyuan",
    name: "Open Origin",
    culture: "Tang Chinese style",
    period: "7th century style",
    denomination: "One cash",
    metal: "Bronze",
    motif: "Square hole with four-character legend",
    image: "kaiyuan.webp",
    mints: [
      "Jinhe",
      "Lanzhai",
      "Wuyan",
      "Qingtai",
      "Baishan",
      "Huaming",
      "Yunlu",
      "Taoxi",
      "Shuiyuan",
      "Mingfeng",
    ],
  },
  {
    id: "nymph",
    name: "Dolphin Nymph",
    culture: "Hellenistic Sicilian style",
    period: "4th century BC style",
    denomination: "Decadrachm",
    metal: "Silver",
    motif: "Nymph circled by dolphins",
    image: "nymph.webp",
    mints: [
      "Arethe",
      "Nerissa",
      "Kymara",
      "Halcyra",
      "Pontia",
      "Eudora",
      "Thalassa",
      "Galenia",
      "Ismara",
      "Delphira",
    ],
  },
  {
    id: "rider",
    name: "Dragon Rider",
    culture: "Edwardian British style",
    period: "Early 20th century style",
    denomination: "Sovereign",
    metal: "Gold",
    motif: "Mounted rider and dragon",
    image: "rider.webp",
    mints: [
      "Ashcombe",
      "Wrenford",
      "Thistlemoor",
      "Kingsmere",
      "Harrowgate",
      "Bellbrook",
      "Oakhurst",
      "Elmswick",
      "Greyhaven",
      "Stonebridge",
    ],
  },
  {
    id: "ducat",
    name: "Mandorla Ducat",
    culture: "Venetian Republic style",
    period: "15th century style",
    denomination: "Ducat",
    metal: "Gold",
    motif: "Standing figure in a starry mandorla",
    image: "ducat.webp",
    mints: [
      "Serenza",
      "Calvona",
      "Murello",
      "Lidora",
      "Torcena",
      "Brentola",
      "Canareggia",
      "Fondaco",
      "Rialva",
      "Dorsena",
    ],
  },
  {
    id: "solidus",
    name: "Orb Solidus",
    culture: "Byzantine style",
    period: "6th century style",
    denomination: "Solidus",
    metal: "Gold",
    motif: "Facing bust holding an orb",
    image: "solidus.webp",
    mints: [
      "Chalcara",
      "Nicaros",
      "Thessira",
      "Amorion",
      "Kerasos",
      "Dyrrha",
      "Sebastra",
      "Prusona",
      "Kotyra",
      "Lampsaros",
    ],
  },
  {
    id: "lion",
    name: "Lion Helm",
    culture: "Macedonian style",
    period: "4th century BC style",
    denomination: "Tetradrachm",
    metal: "Silver",
    motif: "Head in a lion-skin helm",
    image: "lion.webp",
    mints: [
      "Pellara",
      "Aigeira",
      "Amphion",
      "Beroia",
      "Dion",
      "Edessara",
      "Kassope",
      "Lete",
      "Methora",
      "Olynthra",
    ],
  },
]

const pad = (n: number) => String(n).padStart(2, "0")
/** The full-size image of a design, for the site's own pages. */
export const imagePath = (file: string) => `/inventory/images/${file}`
export const imageUrl = (file: string) => `${ORIGIN}/inventory/v3/images/${file}`
export const metadataPath = (serial: number) => `/inventory/v3/${pad(serial)}.json`
export const metadataUrl = (serial: number) => ORIGIN + metadataPath(serial)
export const collectionUrl = `${ORIGIN}/inventory/v3/collection.json`
export const coinPath = (serial: number) => `/coins/${pad(serial)}`

export function asset(serial: number) {
  if (!Number.isInteger(serial) || serial < 1 || serial > SIZE)
    throw new RangeError(`Serial must be 1..${SIZE}`)
  const design = designs[Math.floor((serial - 1) / 10)]
  const mint = design.mints[(serial - 1) % 10]
  return {
    serial,
    design: design.id,
    designName: design.name,
    culture: design.culture,
    period: design.period,
    denomination: design.denomination,
    metal: design.metal,
    motif: design.motif,
    image: design.image,
    mint,
    issuer: `${mint} Mint (fictional)`,
    name: `${mint} ${design.name} #${pad(serial)}`,
  }
}

export const assets = Array.from({ length: SIZE }, (_, i) => asset(i + 1))

export function coinDisplayName(coin: Pick<ReturnType<typeof asset>, "mint" | "designName">) {
  return `${coin.mint} ${coin.designName}`
}

export function metadata(serial: number) {
  const a = asset(serial)
  return {
    name: a.name,
    symbol: SYMBOL,
    description: `${a.name} is a fictional ${a.metal.toLowerCase()} ${a.denomination.toLowerCase()} in the ${a.culture}, credited to the imaginary ${a.mint} mint. It is entry ${serial} of ${SIZE} in ${COLLECTION_NAME}, a fictional collection on Solana Devnet. Illustrative demo only: no physical coin, no value, not for sale.`,
    image: imageUrl(a.image),
    external_url: ORIGIN + coinPath(serial),
    attributes: [
      { trait_type: "Serial", value: serial },
      { trait_type: "Edition", value: EDITION },
      { trait_type: "Design", value: a.designName },
      { trait_type: "Issuer", value: a.issuer },
      { trait_type: "Culture", value: a.culture },
      { trait_type: "Period", value: a.period },
      { trait_type: "Denomination", value: a.denomination },
      { trait_type: "Metal", value: a.metal },
      { trait_type: "Motif", value: a.motif },
      { trait_type: "Status", value: "Fictional demo coin" },
    ],
    properties: { category: "image", files: [{ uri: imageUrl(a.image), type: "image/webp" }] },
    schema: SCHEMA,
  }
}

export const collection = {
  name: COLLECTION_NAME,
  symbol: SYMBOL,
  description: `A fictional collection of ${SIZE} demo coins on Solana Devnet. Each draw hands one original coin to the winner. Illustrative demo only: no physical coins, no value, not for sale.`,
  image: imageUrl("collection.webp"),
  external_url: `${ORIGIN}/`,
  properties: {
    category: "image",
    files: [{ uri: imageUrl("collection.webp"), type: "image/webp" }],
  },
  schema: SCHEMA,
  size: SIZE,
}

// Reads one metadata JSON back into the fields the gallery shows. Anything missing is reported, not invented.
export function readMetadata(
  json: {
    name?: string
    image?: string
    description?: string
    attributes?: { trait_type: string; value: string | number }[]
  } | null,
) {
  const trait = (name: string) => json?.attributes?.find((a) => a.trait_type === name)?.value
  const fields = {
    name: json?.name,
    image: json?.image,
    description: json?.description,
    serial: trait("Serial"),
    edition: trait("Edition"),
    design: trait("Design"),
    issuer: trait("Issuer"),
    culture: trait("Culture"),
    period: trait("Period"),
    denomination: trait("Denomination"),
    metal: trait("Metal"),
    motif: trait("Motif"),
  }
  const missing = Object.entries(fields)
    .filter(([, v]) => v === undefined || v === null || v === "")
    .map(([k]) => k)
  return { ...fields, missing }
}
