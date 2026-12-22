import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// docs/DESIGN.md (lp's values) and src/style.css must name and hold the same tokens.
const design = readFileSync(new URL("../docs/DESIGN.md", import.meta.url), "utf8")
const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
)
const root = css.match(/:root\s*\{([^}]*)\}/)!
const variables = new Map(
  [...root[1]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map(([, name, value]) => [
    name!,
    value!.trim().toLowerCase(),
  ]),
)

function section(name: string) {
  const block = design.match(new RegExp(`^${name}:\\n((?:  .*\\n)+)`, "m"))![1]!
  return new Map(
    [...block.matchAll(/^ {2}([\w-]+): "?([^"\n]+)"?$/gm)].map(([, key, value]) => [key!, value!]),
  )
}

const hex = (value: string) =>
  value.length === 4
    ? "#" +
      value
        .slice(1)
        .split("")
        .map((c) => c + c)
        .join("")
    : value

// Raw colours outside :root that predate the token check. The count may only go down: new rules use tokens.
const LEGACY_RAW_COLOURS: Record<string, number> = {
  "#000": 3,
  "#fff": 3,
  "#fbf3f0": 2,
  "#2e2b24": 1,
  "#f1f6f3": 1,
  "#b49c61": 1,
  "#d5bd78": 1,
  "#474337": 1,
  "#1e1c18": 1,
  "#16140f29": 1,
  "#0006": 1,
  "rgba(22, 20, 15, .14)": 2,
  "rgba(22, 20, 15, .1)": 1,
  "rgb(22 20 15 / .45)": 1,
}
// Removed from DESIGN.md but still on the sheets until the second item 269 change lands after LUS-143.
const PENDING_ROUNDED = new Set(["xl"])

describe("src/style.css holds the DESIGN.md tokens", () => {
  test("every DESIGN.md colour has the same value in :root", () => {
    for (const [name, value] of section("colors")) {
      if (value.startsWith("{")) continue
      expect([name, hex(variables.get(`--${name}`) ?? "missing")]).toEqual([
        name,
        value.toLowerCase(),
      ])
    }
  })

  test("the corner radii are the DESIGN.md steps", () => {
    const rounded = section("rounded")
    for (const [name, value] of variables) {
      const step = name.match(/^--r-(\w+)$/)?.[1]
      if (!step || PENDING_ROUNDED.has(step)) continue
      expect([step, value]).toEqual([step, rounded.get(step) ?? "not in DESIGN.md"])
    }
  })

  test("retired token names are gone", () => {
    expect(css.match(/--highlight\b/g)).toBeNull()
  })

  test("no new raw colours outside :root", () => {
    const rest = (css.slice(0, root.index) + css.slice(root.index! + root[0].length)).replace(
      /url\("data:[^"]*"\)/g,
      "",
    )
    const found: Record<string, number> = {}
    for (const [colour] of rest.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)) {
      const key = colour.toLowerCase()
      found[key] = (found[key] ?? 0) + 1
    }
    const added = Object.entries(found).filter(
      ([colour, count]) => count > (LEGACY_RAW_COLOURS[colour] ?? 0),
    )
    expect(added).toEqual([])
  })
})
