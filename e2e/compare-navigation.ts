// Prints a before/after Markdown table from two runs of measure-navigation.ts.
//   bun e2e/compare-navigation.ts shots/lus-117/<before>.json shots/lus-117/<after>.json [...more pairs]
import { readFile } from "node:fs/promises"

type Run = {
  summary: Record<string, string | number>[]
}
const columns = ["selected", "viewport", "presented", "bodyFull", "data"] as const
const files = process.argv.slice(2)
console.log(
  "| condition | visit | page | n | RSC | " +
    columns.map((c) => c + " before → after").join(" | ") +
    " |",
)
console.log("| --- | --- | --- | --- | --- |" + columns.map(() => " --- |").join(""))
for (let i = 0; i < files.length; i += 2) {
  const [before, after] = await Promise.all(
    [files[i], files[i + 1]].map(async (file) => JSON.parse(await readFile(file!, "utf8")) as Run),
  )
  for (const row of after!.summary) {
    const old = before!.summary.find(
      (other) =>
        other.condition === row.condition && other.visit === row.visit && other.to === row.to,
    )
    if (!old) continue
    const cells = columns.map((column) => `${old[column] ?? "—"} → ${row[column] ?? "—"}`)
    console.log(
      `| ${row.condition} | ${row.visit} | ${row.to} | ${row.n} | ${old.rsc} → ${row.rsc} | ${cells.join(" | ")} |`,
    )
  }
}
