import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// lp DESIGN.md: 操作できる要素（ボタン、入力欄、チップ）はピル型（rounded.full）。
// Selects, .text-input and text inputs share one pill outline. A rule whose subject is one of them
// may round it only with var(--r-full) and may set appearance only to none. The shared rules must
// declare both, so deleting a declaration fails too. e2e/controls.spec.ts checks the computed
// result of the built CSS in Chromium.
const PILL = "DESIGN.md: 操作要素はピル型。"
const TEXT_TYPES = new Set(["text", "number", "email", "search"])

type Rule = { selector: string; declarations: Map<string, string> }

function rules(css: string): Rule[] {
  const found: Rule[] = []
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "")
  for (const [, selector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = new Map<string, string>()
    for (const part of body!.split(";")) {
      const colon = part.indexOf(":")
      if (colon > 0)
        declarations.set(
          part.slice(0, colon).trim().toLowerCase(),
          part
            .slice(colon + 1)
            .replace(/!important/i, "")
            .trim(),
        )
    }
    found.push({ selector: selector!.trim(), declarations })
  }
  return found
}

// Splits at top-level occurrences of `at` (a separator or combinator test), ignoring (), [] and quotes.
function splitTopLevel(text: string, at: (char: string) => boolean) {
  const parts = [""]
  let depth = 0
  let quote = ""
  for (const char of text) {
    if (quote) quote = char === quote ? "" : quote
    else if (char === '"' || char === "'") quote = char
    else if (char === "(" || char === "[") depth++
    else if (char === ")" || char === "]") depth--
    else if (!depth && at(char)) {
      parts.push("")
      continue
    }
    parts[parts.length - 1] += char
  }
  return parts.map((part) => part.trim()).filter(Boolean)
}

function withoutArguments(compound: string, names: string[]) {
  let out = ""
  for (let i = 0; i < compound.length; i++) {
    const name = names.find((n) => compound.startsWith(`:${n}(`, i))
    if (!name) {
      out += compound[i]
      continue
    }
    let depth = 0
    for (i += name.length + 1; i < compound.length; i++) {
      if (compound[i] === "(") depth++
      else if (compound[i] === ")" && --depth === 0) break
    }
  }
  return out
}

type Control = "select" | "text"

// The element a complex selector styles is its last compound: `select option` styles the option,
// `label:has(input:checked)` the label, `select::picker-icon` a pseudo-element.
function subjectOf(selector: string): Control | null {
  const compound = splitTopLevel(selector, (char) => /[\s>+~]/.test(char)).at(-1) ?? ""
  if (compound.includes("::")) return null
  const own = withoutArguments(compound, ["has", "not"])
  if (/(?:^|[(,\s])select(?![-\w])/.test(own)) return "select"
  if (/\.text-input(?![-\w])/.test(own)) return "text"
  if (!/(?:^|[(,\s])input(?![-\w])/.test(own)) return null
  const type = own.match(/\[type=["']?(\w+)["']?\]/)?.[1]
  return !type || TEXT_TYPES.has(type.toLowerCase()) ? "text" : null
}

function targets(selectorList: string) {
  return splitTopLevel(selectorList, (char) => char === ",").flatMap((selector) => {
    const control = subjectOf(selector)
    return control ? [{ selector, control }] : []
  })
}

function pillProblems(css: string) {
  const problems: string[] = []
  const all = rules(css)
  for (const { selector, declarations } of all) {
    const hit = targets(selector)
    if (!hit.length) continue
    for (const [property, value] of declarations) {
      if (/^border(?:-[a-z]+)*-radius$/.test(property) && value !== "var(--r-full)")
        problems.push(`${PILL}\`${selector}\` の ${property}: ${value} を var(--r-full) にする`)
      if (property === "all")
        problems.push(`${PILL}\`${selector}\` の all: ${value} が角丸と appearance を消す`)
      if (
        /^(?:-webkit-)?appearance$/.test(property) &&
        value !== "none" &&
        hit.some(({ control }) => control === "select")
      )
        problems.push(
          `${PILL}\`${selector}\` の ${property}: ${value} でブラウザ標準の矢印と余白に戻る`,
        )
    }
  }
  const shared = (name: string) =>
    all.filter(({ selector }) =>
      splitTopLevel(selector, (char) => char === ",").some((part) => part === name),
    )
  const select = shared("select")
  if (!select.some(({ declarations }) => declarations.get("appearance") === "none"))
    problems.push(
      `${PILL}select の共通規則に appearance: none が無く、ブラウザ標準の矢印と余白が出る`,
    )
  for (const [name, list] of [
    ["select", select],
    [".text-input", shared(".text-input")],
  ] as const)
    if (
      (name === "select" || list.length) &&
      !list.some(({ declarations }) => declarations.get("border-radius") === "var(--r-full)")
    )
      problems.push(`${PILL}${name} の共通規則に border-radius: var(--r-full) が無い`)
  return problems
}

describe("form controls follow the pill outline", () => {
  test("src/style.css rounds selects and text inputs only with var(--r-full)", () => {
    const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8")
    expect(pillProblems(css)).toEqual([])
  })

  test("the check looks at the element each selector styles", () => {
    const subjects = {
      select: "select",
      ".demo-controls select": "select",
      "select:focus-visible": "select",
      ".controls > select[aria-label='Wallet to use']": "select",
      "input[type=number]": "text",
      'input[type="search"]': "text",
      ".demo-confirm input": "text",
      ".text-input": "text",
      ".price .text-input:focus": "text",
      "select option": null,
      "select::picker-icon": null,
      "::selection": null,
      ".tab[aria-selected=true]": null,
      ".tickets label:has(input:checked)": null,
      "input[type=radio]": null,
      ".select-row": null,
      ".text-input-hint": null,
    }
    for (const [selector, control] of Object.entries(subjects))
      expect([selector, subjectOf(selector)]).toEqual([selector, control])
  })

  const base =
    "select, .text-input { appearance: none; border-radius: var(--r-full) }\n" +
    'select { background: url("data:image/svg+xml,%3Csvg/%3E") no-repeat right 20px center }\n'

  test("the check passes the shared rules and rules for other elements", () => {
    expect(pillProblems(base)).toEqual([])
    expect(pillProblems(base + "select option { border-radius: 0 }")).toEqual([])
  })

  test("the check fails each way the pill can break", () => {
    const broken: [string, string][] = [
      [
        base.replace("appearance: none; ", ""),
        `${PILL}select の共通規則に appearance: none が無く、ブラウザ標準の矢印と余白が出る`,
      ],
      [
        base.replace("; border-radius: var(--r-full)", ""),
        `${PILL}select の共通規則に border-radius: var(--r-full) が無い`,
      ],
      [
        base.replace("border-radius: var(--r-full)", "border-radius: var(--r-sm)"),
        `${PILL}\`select, .text-input\` の border-radius: var(--r-sm) を var(--r-full) にする`,
      ],
      [
        base + "select { appearance: auto }",
        `${PILL}\`select\` の appearance: auto でブラウザ標準の矢印と余白に戻る`,
      ],
      [
        base +
          "@media (width < 600px) { .demo-controls select,.demo-confirm input { border-radius: var(--r-sm) } }",
        `${PILL}\`.demo-controls select,.demo-confirm input\` の border-radius: var(--r-sm) を var(--r-full) にする`,
      ],
      [
        base + ".price .text-input { border-top-left-radius: 6px }",
        `${PILL}\`.price .text-input\` の border-top-left-radius: 6px を var(--r-full) にする`,
      ],
    ]
    for (const [css, problem] of broken) expect(pillProblems(css)).toContain(problem)
  })
})
