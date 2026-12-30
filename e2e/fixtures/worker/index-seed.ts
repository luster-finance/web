// Writes the index that the test Worker starts with, and the answers its RPC keeps giving, into one directory.
//   bun e2e/fixtures/worker/index-seed.ts <directory>
import { Database } from "bun:sqlite"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { config, fakeChain } from "../../../tests/v3-chain.ts"
import { runIndex } from "../../../worker/v3/indexer.ts"
import { d1FromSqlite } from "../../../worker/v3/sqlite-d1.ts"

/** Coins already drawn, oldest first. The rest are in the pool. */
const drawn = [4, 84, 27, 93, 58, 67, 13, 53, 40, 57]
const HOUR = 3600

const directory = process.argv[2]
if (!directory) throw new Error("Usage: bun e2e/fixtures/worker/index-seed.ts <directory>")

const chain = fakeChain()
chain.seed()
for (const serial of drawn) chain.settle(serial)
// The ticker and Activity show how long ago a draw was, so the draws end one hour before the start.
const now = Math.floor(Date.now() / 1000)
for (const [i, { json }] of chain.txs.entries())
  json.blockTime = now - (chain.txs.length - i) * HOUR

const sqlite = new Database(":memory:")
sqlite.exec(readFileSync("migrations/0001_index.sql", "utf8"))
const db = d1FromSqlite(sqlite)
const fetchMetadata = async (uri: string) =>
  JSON.parse(readFileSync("public" + new URL(uri).pathname, "utf8")) as unknown
const unfinished = sqlite.query<{ n: number }, []>(
  "SELECT (SELECT COUNT(*) FROM v3_queue) + (SELECT COUNT(*) FROM v3_assets WHERE metadata IS NULL) AS n",
)
// The first pass discovers the chain. Every later pass must finish some of that work.
let previous = Infinity
while (previous) {
  await runIndex({ db, rpc: chain.rpc, config, fetchMetadata, pause: async () => {} })
  const { n } = unfinished.get()!
  if (n >= previous) {
    const queued = sqlite
      .query<{ signature: string }, []>("SELECT signature FROM v3_queue ORDER BY slot, signature")
      .all()
      .map(({ signature }) => signature)
    const missing = sqlite
      .query<{ serial: number; uri: string | null }, []>(
        "SELECT serial, uri FROM v3_assets WHERE metadata IS NULL ORDER BY serial",
      )
      .all()
      .map(({ serial, uri }) => (uri ? `#${serial} (${uri})` : `#${serial}`))
    throw new Error(
      `The test index stopped making progress.\nQueued transactions: ${queued.join(", ") || "none"}\nMissing metadata: ${missing.join(", ") || "none"}`,
    )
  }
  previous = n
}

const literal = (value: string | number | null) =>
  typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value ?? "NULL")
const inserts = ["v3_meta", "v3_assets", "v3_events", "v3_transfers"].flatMap((table) =>
  sqlite
    .query<Record<string, string | number | null>, []>(`SELECT * FROM ${table}`)
    .all()
    .map(
      (row) =>
        `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")});`,
    ),
)
writeFileSync(join(directory, "9999_test_index.sql"), inserts.join("\n") + "\n")

const [accounts, pool] = await chain.rpc.batch([
  ["getMultipleAccounts", []],
  ["getAccountInfo", []],
])
// The index has read every transaction, so there is never a newer signature.
const answers = { getMultipleAccounts: accounts, getAccountInfo: pool, getSignaturesForAddress: [] }
writeFileSync(join(directory, "chain.json"), JSON.stringify(answers))
