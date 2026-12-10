// Writes public/inventory/*.json from src/inventory/metadata.ts. Published files are immutable: the script
// refuses to change an existing file unless FORCE=1 (only before the assets are minted).
import { existsSync, readFileSync, writeFileSync } from "node:fs"

import { SIZE, collection, metadata } from "../src/inventory/metadata.ts"

const dir = new URL("../public/inventory/", import.meta.url)
const write = (name: string, body: ReturnType<typeof metadata> | typeof collection) => {
  const file = new URL(name, dir),
    text = JSON.stringify(body, null, 2) + "\n"
  if (existsSync(file) && readFileSync(file, "utf8") !== text && process.env.FORCE !== "1")
    throw new Error(name + " is published; refusing to change it")
  writeFileSync(file, text)
}
write("collection.json", collection)
for (let s = 1; s <= SIZE; s++) write(String(s).padStart(2, "0") + ".json", metadata(s))
console.log("wrote", SIZE + 1, "files")
