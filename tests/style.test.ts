import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// lp DESIGN.md: 操作できる要素（ボタン、入力欄、チップ）はピル型（rounded.full）。
// The selects and text fields of this app share one pill outline, so a rule that targets them
// may only round them with var(--r-full), and the shared select rule must drop the native look.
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
        declarations.set(part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim())
    }
    found.push({ selector: selector!.trim(), declarations })
  }
  return found
}

// Drops :has(...) arguments so `label:has(input:checked)` counts as a label, not an input.
function withoutHas(selector: string) {
  let out = ""
  for (let i = 0; i < selector.length; i++) {
    if (!selector.startsWith(":has(", i)) {
      out += selector[i]
      continue
    }
    let depth = 0
    for (i += 4; i < selector.length; i++) {
      if (selector[i] === "(") depth++
      else if (selector[i] === ")" && --depth === 0) break
    }
  }
  return out
}

function targetsTextControl(selector: string) {
  const s = withoutHas(selector)
  if (/(?<![-\w.#:[="'])select(?![-\w])/.test(s) || /\.text-input(?![-\w])/.test(s)) return true
  for (const [, type] of s.matchAll(/(?<![-\w.#:[="'])input(?![-\w])(\[type=["']?(\w+)["']?\])?/g))
    if (!type) return true
  for (const [, type] of s.matchAll(/(?<![-\w.#:[="'])input\[type=["']?(\w+)["']?\]/g))
    if (TEXT_TYPES.has(type!.toLowerCase())) return true
  return false
}

function pillProblems(css: string) {
  const problems: string[] = []
  const all = rules(css)
  for (const { selector, declarations } of all) {
    if (!targetsTextControl(selector)) continue
    for (const [property, value] of declarations)
      if (/^border(?:-[a-z]+)*-radius$/.test(property) && value !== "var(--r-full)")
        problems.push(
          `DESIGN.md: 操作要素はピル型。\`${selector}\` の ${property}: ${value} を var(--r-full) にする`,
        )
  }
  const base = all.filter(({ selector }) =>
    selector.split(",").some((part) => part.trim() === "select"),
  )
  if (!base.some(({ declarations }) => declarations.get("appearance") === "none"))
    problems.push(
      "DESIGN.md: 操作要素はピル型。select の共通規則に appearance: none が無く、ブラウザ標準の矢印と余白が出る",
    )
  return problems
}

describe("form controls follow the pill outline", () => {
  test("src/style.css rounds selects and text inputs only with var(--r-full)", () => {
    const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8")
    expect(pillProblems(css)).toEqual([])
  })

  test("the check targets selects, text inputs and .text-input, not labels or radios", () => {
    for (const selector of [
      "select",
      ".demo-controls select",
      ".demo-controls select,.demo-confirm input",
      "input[type=number]",
      'input[type="search"]',
      ".text-input",
      ".price .text-input:focus",
    ])
      expect([selector, targetsTextControl(selector)]).toEqual([selector, true])
    for (const selector of [
      "::selection",
      ".tab[aria-selected=true]",
      ".tickets label:has(input:checked)",
      "input[type=radio]",
      ".select-row",
      ".text-input-hint",
    ])
      expect([selector, targetsTextControl(selector)]).toEqual([selector, false])
  })

  test("the check fails a squared select and a select without appearance: none", () => {
    const squared =
      "select { appearance: none; border-radius: var(--r-full) }\n" +
      "@media (max-width: 600px) { .demo-controls select,.demo-confirm input { border-radius: var(--r-sm) } }"
    expect(pillProblems(squared)).toEqual([
      "DESIGN.md: 操作要素はピル型。`.demo-controls select,.demo-confirm input` の border-radius: var(--r-sm) を var(--r-full) にする",
    ])
    expect(pillProblems("select { height: 48px; border-radius: var(--r-full) }")).toEqual([
      "DESIGN.md: 操作要素はピル型。select の共通規則に appearance: none が無く、ブラウザ標準の矢印と余白が出る",
    ])
  })
})
