import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"

import { inventoryFiles } from "../scripts/inventory"

const dir = new URL("../public/inventory/", import.meta.url)
const read = (path: string) => readFileSync(new URL(path, dir))
const BASE = "https://testnet.luster.finance/inventory"

type Metadata = {
  name: string
  schema: string
  description: string
  image: string
  external_url: string
  size?: number
  properties: { files: { uri: string; type: string }[] }
  attributes: { trait_type: string; value: string | number }[]
}
type Release = { collection: Metadata; coins: Metadata[]; images: Map<string, Buffer> }

const parse = (path: string): Metadata => JSON.parse(read(path).toString("utf8"))
const number = (serial: number) => String(serial).padStart(2, "0")
const release = (): Release => ({
  collection: parse("collection.json"),
  coins: Array.from({ length: 100 }, (_, i) => parse(number(i + 1) + ".json")),
  images: new Map(
    readdirSync(new URL("images/", dir)).map((file) => [
      `${BASE}/images/${file}`,
      read("images/" + file),
    ]),
  ),
})

// What scripts/gacha-devnet.ts in contracts needs before it issues the coins, plus this site's own promises
// about the text: every coin stands alone, so no serial number, and no generation or retired edition name.
// Each message names the rule, so a test can tell which one failed.
function check({ collection, coins, images }: Release) {
  const rule = (name: string, ok: unknown) => {
    if (!ok) throw new Error(name)
  }
  for (const data of [collection, ...coins]) {
    rule("schema", data.schema === "luster.demo-coin")
    rule("fictional", /fictional/i.test(data.description))
    rule("no value", /no value, not for sale/.test(data.description))
    rule("no generation", !/\bv\d|legacy/i.test(JSON.stringify(data)))
    rule("no retired name", !/Demo Edition/i.test(JSON.stringify(data)))
    rule("image URL", data.image.startsWith(BASE + "/images/"))
    rule(
      "image file entry",
      data.properties.files.some((f) => f.uri === data.image && f.type === "image/webp"),
    )
    const image = images.get(data.image)
    rule("image exists", image)
    rule("RIFF", image?.toString("ascii", 0, 4) === "RIFF")
    rule("WEBP", image?.toString("ascii", 8, 12) === "WEBP")
  }
  rule("collection name", collection.name === "Luster Coin Pack")
  rule("collection size", collection.size === 100)
  rule("100 coins", coins.length === 100)
  rule("unique names", new Set(coins.map((coin) => coin.name)).size === 100)
  for (const [i, coin] of coins.entries()) {
    const traits = Object.fromEntries(coin.attributes.map((a) => [a.trait_type, a.value]))
    rule("no number", !/[#\d]/.test(coin.name + coin.description) && !("Serial" in traits))
    rule("Edition", traits.Edition === "Luster Coin Pack")
    rule("Status", traits.Status === "Fictional demo coin")
    for (const key of ["Issuer", "Culture", "Period", "Denomination", "Metal", "Motif"])
      rule(key, traits[key])
    // The program rejects an empty or longer on-chain name.
    rule("name length", coin.name && Buffer.byteLength(coin.name) <= 64)
    rule("coin page", coin.external_url === "https://testnet.luster.finance/coins/" + number(i + 1))
  }
}

// Breaks the last coin, so a check that stops early fails too.
const coin = (change: (coin: Metadata) => void) => (r: Release) => change(r.coins[99])
const trait = (name: string, value: string | number) =>
  coin((c) => {
    c.attributes.find((a) => a.trait_type === name)!.value = value
  })
const image = (change: (bytes: Buffer) => void) => (r: Release) =>
  change(r.images.get(r.coins[99].image)!)

const broken: [rule: string, change: (release: Release) => void][] = [
  ["schema", coin((c) => (c.schema = "luster.demo-coin/1"))],
  ["schema", (r) => (r.collection.schema = "luster.demo-coin/1")],
  ["fictional", coin((c) => (c.description = c.description.replaceAll("fictional", "rare")))],
  ["no value", coin((c) => (c.description = c.description.replace("no value, ", "")))],
  ["no generation", coin((c) => (c.description += " Edition V3."))],
  ["no generation", (r) => (r.collection.name += " V3")],
  ["no generation", coin((c) => (c.image = c.image.replace("/images/", "/images/legacy-")))],
  ["no retired name", coin((c) => (c.description += " Luster Demo Edition."))],
  ["no retired name", (r) => (r.collection.name = "Luster Demo Edition")],
  ["image URL", coin((c) => (c.image = c.image.replace("/images/", "/")))],
  ["image file entry", coin((c) => (c.properties.files[0].uri += "?1"))],
  ["image file entry", coin((c) => (c.properties.files[0].type = "image/png"))],
  ["image exists", (r) => r.images.delete(r.coins[99].image)],
  ["RIFF", image((bytes) => bytes.write("JUNK", 0))],
  ["WEBP", image((bytes) => bytes.write("WAVE", 8))],
  ["collection name", (r) => (r.collection.name = "Luster coin pack")],
  ["collection size", (r) => (r.collection.size = 99)],
  ["100 coins", (r) => r.coins.pop()],
  ["unique names", (r) => (r.coins[99].name = r.coins[98].name)],
  ["no number", coin((c) => (c.name += " #100"))],
  ["no number", coin((c) => (c.description += " It is entry 100 of 100."))],
  ["no number", coin((c) => c.attributes.push({ trait_type: "Serial", value: 100 }))],
  ["Edition", trait("Edition", "Demo")],
  ["Status", trait("Status", "Demo coin")],
  ["Issuer", trait("Issuer", "")],
  ["Culture", trait("Culture", "")],
  ["Period", trait("Period", "")],
  ["Denomination", trait("Denomination", "")],
  ["Metal", trait("Metal", "")],
  ["Motif", trait("Motif", "")],
  ["name length", coin((c) => (c.name = ""))],
  ["name length", coin((c) => (c.name = "x".repeat(64) + c.name))],
  ["coin page", coin((c) => (c.external_url += "/"))],
]

describe("published coin metadata", () => {
  test("all 101 files pass the checks made before the coins are issued", () => {
    expect(() => check(release())).not.toThrow()
  })

  test.each(broken)("the check fails when only this rule is broken: %s", (rule, change) => {
    const changed = release()
    change(changed)
    expect(() => check(changed)).toThrow(new Error(rule))
  })

  test("each coin keeps the picture its number has in the issued edition, ten coins to a design", () => {
    const uses: Record<string, number> = {}
    for (let serial = 1; serial <= 100; serial++) {
      const [picture, issued] = ["", "v3/"].map((edition) =>
        parse(edition + number(serial) + ".json").image.replace(`${BASE}/${edition}images/`, ""),
      )
      expect(picture).toBe(issued)
      expect(read("images/" + picture).equals(read("v3/images/" + issued))).toBe(true)
      uses[picture] = (uses[picture] ?? 0) + 1
    }
    expect(Object.values(uses)).toEqual(Array(10).fill(10))
  })

  test("running the generator again changes nothing", () => {
    for (const [name, text] of inventoryFiles()) expect(read(name).toString("utf8")).toBe(text)
  })

  // Issuing a coin seals its file's hash on chain, so after that even a whitespace change breaks the match.
  // Fix the file, not the list. In public/inventory, `shasum -a 256 -c ../../tests/inventory.sha256` agrees.
  test("no published file is added, removed or changed by a byte", () => {
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.(?:json|webp)$/.test(path))
      .sort()
      .map((path) => createHash("sha256").update(read(path)).digest("hex") + "  " + path)
    const pinned = readFileSync(new URL("inventory.sha256", import.meta.url), "utf8")
    expect(files).toEqual(pinned.trimEnd().split("\n"))
  })
})
