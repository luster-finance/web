// Test adapter. Local Workers use a local D1 binding.
import type { Database } from "bun:sqlite"

import type { Binding, IndexDb, IndexResult, IndexRow, Statement } from "./types"
export function d1FromSqlite(sqlite: Database): IndexDb {
  const execute = new WeakMap<Statement, () => IndexResult>()
  const bound = (sql: string, params: Binding[] = []): Statement => {
    const query = () => sqlite.query<IndexRow, Binding[]>(sql)
    const mutate = () => ({ success: true, meta: { changes: query().run(...params).changes } })
    const statement: Statement = {
      bind: (...values) => bound(sql, values),
      first: async () => query().get(...params),
      all: async () => ({ results: query().all(...params) }),
      run: async () => mutate(),
    }
    execute.set(statement, () => {
      if (/^\s*(SELECT|WITH)\b/i.test(sql))
        return { success: true, results: query().all(...params) }
      if (sql.endsWith(" RETURNING value")) {
        const results = query().all(...params)
        const { changes } = sqlite
          .query<{ changes: number }, []>("SELECT changes() AS changes")
          .get()!
        return { success: true, results, meta: { changes } }
      }
      return mutate()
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
