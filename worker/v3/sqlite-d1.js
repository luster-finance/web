// A minimal D1-compatible wrapper over a synchronous SQLite handle (node:sqlite or bun:sqlite), for local
// development and tests. Production uses the real D1 binding.
export function d1FromSqlite(sqlite) {
  const statement = sql => (sqlite.prepare ?? sqlite.query).call(sqlite, sql)
  const bound = (sql, params = []) => ({
    bind: (...next) => bound(sql, next),
    first: async () => statement(sql).get(...params) ?? null,
    all: async () => ({ results: statement(sql).all(...params) }),
    run: async () => { const r = statement(sql).run(...params); return { meta: { changes: Number(r?.changes ?? 0) } } },
    // Like D1, a batched SELECT returns its rows.
    _run: () => /^\s*(SELECT|WITH)\b/i.test(sql) ? { results: statement(sql).all(...params) } : statement(sql).run(...params),
  })
  return {
    prepare: sql => bound(sql),
    batch: async list => {
      sqlite.exec('BEGIN')
      try { const out = list.map(s => s._run()); sqlite.exec('COMMIT'); return out } catch (error) { sqlite.exec('ROLLBACK'); throw error }
    },
  }
}
