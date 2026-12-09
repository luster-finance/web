import { defineConfig, loadEnv } from 'vite'

// In `vite` and `vite preview`, /api/* runs the same handler as the Cloudflare Worker (worker/index.js),
// with variables from .env. Secrets stay on the server side either way.
function workerApi(mode) {
  const env = loadEnv(mode, process.cwd(), '')
  const mount = load => (req, res, next) => {
    if (!req.url.startsWith('/api/')) return next()
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      try {
        const { handleApi } = await load()
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
        const response = await handleApi(new Request(new URL(req.url, 'http://localhost'), { method: req.method, headers: req.headers, body }), env)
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
