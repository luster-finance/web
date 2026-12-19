// Prepares the index database for the Worker: applies migrations/, adds the columns an older database lacks,
// then checks every table and column the Worker reads. Pass --local or --remote, plus any Wrangler D1 options.
//   bun scripts/prepare-index.ts --remote
// Each step can run again. It exits non-zero, before any deploy, when the database is still not usable.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { addedTables, missingColumns } from "../worker/v3/indexer.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url))
const options = process.argv.slice(2)
const d1 = (...args: string[]) =>
  execFileSync(process.execPath, [wrangler, "d1", ...args, "INDEX_DB", ...options], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })
const execute = (sql: string) => d1("execute", "--json", "--command=" + sql)
const columns = (table: string) =>
  (
    JSON.parse(execute(`SELECT name FROM pragma_table_info('${table}')`)) as {
      results: { name: string }[]
    }[]
  )[0]!.results.map(({ name }) => name)

d1("migrations", "apply")
for (const table of addedTables)
  for (const sql of missingColumns(table, columns(table))) {
    try {
      execute(sql)
    } catch (error) {
      // A Worker that predates migrations/ may add the same column at the same moment.
      if (missingColumns(table, columns(table)).includes(sql)) throw error
    }
    console.log(sql)
  }
execute(readFileSync(new URL("../worker/v3/schema-check.sql", import.meta.url), "utf8"))
console.log("The index database is ready.")
