import { defineConfig, loadEnv } from 'vite'

// In `vite` and `vite preview`, /api/* runs the same handler as the Cloudflare Worker (worker/index.js),
// with variables from .env. Secrets stay on the server side either way.
// /api/v3/* uses a local SQLite file in place of the D1 binding (same SQL), indexing the real Devnet program.
async function localDb() {
  const { DatabaseSync } = await import('node:sqlite')
  const { d1FromSqlite } = await import('./worker/v3/sqlite-d1.js')
  const { mkdirSync } = await import('node:fs')
  mkdirSync('.local', { recursive: true })
  return d1FromSqlite(new DatabaseSync('.local/index-v3.db'))
}

function workerApi(mode) {
  const env = loadEnv(mode, process.cwd(), '')
  let db
  const mount = load => (req, res, next) => {
    if (!req.url.startsWith('/api/')) return next()
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      try {
        const worker = (await load()).default
        db ??= await localDb()
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
        const ctx = { local: true, waitUntil: promise => promise.catch(error => console.error(error)) }
        const response = await worker.fetch(new Request(new URL(req.url, 'http://localhost'), { method: req.method, headers: req.headers, body }), { ...env, INDEX_DB: db }, ctx)
        res.statusCode = response.status
        response.headers.forEach((value, key) => res.setHeader(key, value))
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch (error) { next(error) }
    })
  }
  return {
    name: 'luster-worker-api',
    configureServer(server) { server.middlewares.use(mount(() => server.ssrLoadModule('/worker/index.js'))) },
    configurePreviewServer(server) { server.middlewares.use(mount(() => import('./worker/index.js'))) },
  }
}

export default defineConfig(({ mode }) => ({ plugins: [workerApi(mode)] }))
