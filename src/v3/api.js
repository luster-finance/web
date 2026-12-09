// Browser client for the Edition V3 index (/api/v3/*, served by worker/v3/api.js).
export class IndexError extends Error {
  constructor(message, status) { super(message); this.status = status }
}

async function get(path, init) {
  let response
  try { response = await fetch('/api/v3' + path, { headers: { accept: 'application/json' }, ...init }) }
  catch { throw new IndexError('The index could not be reached. Check your connection and try again.', 0) }
  let body = null
  try { body = await response.json() } catch {}
  if (!response.ok) throw new IndexError(body?.error ?? `The index answered HTTP ${response.status}.`, response.status)
  return body
}

export const inventory = ({ page = 1, limit = 20, status = 'all', owner } = {}) =>
  get(`/inventory?${new URLSearchParams({ page, limit, status, ...(owner ? { owner } : {}) })}`)
export const assetBySerial = serial => get(`/assets/${serial}`)
export const transaction = signature => get(`/tx/${signature}`)
export const events = ({ page = 1, limit = 20 } = {}) => get(`/events?${new URLSearchParams({ page, limit })}`)
export const refresh = () => get('/refresh', { method: 'POST' })

// Index freshness in words, so pages never present stale data as current.
export function freshness(index) {
  if (!index?.indexedAt && index?.lastError) return { tone: 'warn', text: `Indexing is failing (${index.lastError}). It retries every minute; nothing below is shown until it succeeds.` }
  if (!index?.indexedAt) return { tone: 'pending', text: 'Not indexed yet. The first run starts within a minute.' }
  const s = Math.round(index.ageMs / 1000)
  const lag = index.backlog ? ` · ${index.backlog} older transactions still to index` : ''
  const error = index.lastError && index.lastErrorAt > index.indexedAt ? ` · last run failed (${index.lastError}); showing slot ${index.indexedSlot}` : ''
  const tone = error || s > 120 ? 'warn' : index.running || index.refreshing ? 'pending' : 'ok'
  return { tone, text: `Indexed at slot ${index.indexedSlot.toLocaleString('en-US')}, ${s < 60 ? s + 's' : Math.round(s / 60) + ' min'} ago${index.running || index.refreshing ? ' · updating now' : ''}${lag}${error}` }
}
