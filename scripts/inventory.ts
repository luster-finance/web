// Writes public/inventory/*.json, the coin metadata the gacha program's asset URIs point at. Issuing
// a coin seals its file's SHA-256 on chain, so this script never changes an existing file.
// Each coin stands on its own: only the file name and page URL carry its number, never the text.
// public/inventory/v3/ holds the files of coins that are already issued. It is frozen and has no generator.
import { existsSync, readFileSync, writeFileSync } from "node:fs"

import { ORIGIN, SIZE, SYMBOL, asset, coinDisplayName, coinPath } from "../src/inventory/v3.ts"

const COLLECTION = "Luster Coin Pack"
const SCHEMA = "luster.demo-coin"

const picture = (file: string) => {
  const uri = `${ORIGIN}/inventory/images/${file}`
  return { image: uri, properties: { category: "image", files: [{ uri, type: "image/webp" }] } }
}

function coin(serial: number) {
  const a = asset(serial)
  const name = coinDisplayName(a)
  const { image, properties } = picture(a.image)
  return {
    name,
    symbol: SYMBOL,
    description: `${name} is a fictional ${a.metal.toLowerCase()} ${a.denomination.toLowerCase()} in the ${a.culture}, credited to the imaginary ${a.mint} mint. It belongs to the ${COLLECTION}, a fictional collection on Solana Devnet. Illustrative demo only: no physical coin, no value, not for sale.`,
    image,
    external_url: ORIGIN + coinPath(serial),
    attributes: [
      { trait_type: "Edition", value: COLLECTION },
      { trait_type: "Design", value: a.designName },
      { trait_type: "Issuer", value: a.issuer },
      { trait_type: "Culture", value: a.culture },
      { trait_type: "Period", value: a.period },
      { trait_type: "Denomination", value: a.denomination },
      { trait_type: "Metal", value: a.metal },
      { trait_type: "Motif", value: a.motif },
      { trait_type: "Status", value: "Fictional demo coin" },
    ],
    properties,
    schema: SCHEMA,
  }
}

function collection() {
  const { image, properties } = picture("collection.webp")
  return {
    name: COLLECTION,
    symbol: SYMBOL,
    description: `A fictional collection of ${SIZE} demo coins on Solana Devnet. Each draw hands one original coin to the winner. Illustrative demo only: no physical coins, no value, not for sale.`,
    image,
    external_url: `${ORIGIN}/`,
    properties,
    schema: SCHEMA,
    size: SIZE,
  }
}

/** Every generated file by name, with its exact text. */
export function inventoryFiles() {
  const text = (body: object) => JSON.stringify(body, null, 2) + "\n"
  const files = new Map([["collection.json", text(collection())]])
  for (let serial = 1; serial <= SIZE; serial++)
    files.set(String(serial).padStart(2, "0") + ".json", text(coin(serial)))
  return files
}

if (import.meta.main) {
  const dir = new URL("../public/inventory/", import.meta.url)
  const files = inventoryFiles()
  for (const [name, text] of files) {
    const file = new URL(name, dir)
    if (!existsSync(file)) writeFileSync(file, text)
    else if (readFileSync(file, "utf8") !== text)
      throw new Error(name + " is published; refusing to change it")
  }
  console.log("checked", files.size, "files")
}
