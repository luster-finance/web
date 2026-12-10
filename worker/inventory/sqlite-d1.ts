// Test adapter. Local Workers use a local D1 binding.
import type { Database } from "bun:sqlite"

import type { Binding, IndexDb, IndexRow, Statement } from "./types"
export function d1FromSqlite(sqlite: Database): IndexDb {
  const execute = new WeakMap<Statement, () => { results?: IndexRow[] }>()
  const bound = (sql: string, params: Binding[] = []): Statement => {
    const query = () => sqlite.query<IndexRow, Binding[]>(sql)
    const statement: Statement = {
      bind: (...values) => bound(sql, values),
      first: async () => query().get(...params),
      all: async () => ({ results: query().all(...params) }),
      run: async () => query().run(...params),
    }
    execute.set(statement, () => {
      if (/^\s*(SELECT|WITH)\b/i.test(sql)) return { results: query().all(...params) }
      query().run(...params)
      return {}
    })
    return statement
  }
  return {
    prepare: bound,
    batch: async (list) =>
      sqlite.transaction(() =>
        list.map((s) => {
          const run = execute.get(s)
          if (!run) throw new Error("Statement belongs to another database")
          return run()
        }),
      )(),
  }
}
