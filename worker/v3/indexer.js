// Edition V3 index: an event-backed, persistent index of the 100 pre-minted Core assets, kept in D1.
//
// Each run (cron every minute, or on demand when a reader finds it stale):
//   1. pulls new signatures for the pool (escrow owner: requests, settlements) and the collection (seeding and
//      every transfer of a collection asset), oldest first, from a saved cursor per address;
//   2. reads those transactions and stores each one as an event, plus one transfer row per Core transfer, with
//      the previous owner known to the index;
//   3. re-reads all 100 asset accounts and the pool in one batch, so current ownership and escrow availability
//      always equal chain state at `indexed_slot`, even if an event was missed;
//   4. loads off-chain metadata for assets whose URI it has not read yet (a few per run).
// Readers get the index slot and the chain slot, so lag is visible instead of hidden.
import { PublicKey } from '@solana/web3.js'
import { availableSerials, decodeAsset, decodePool, eventKind, fromBase64, readTransaction } from './decode.js'

export const SIZE = 100
const LEASE_MS = 120_000
const SIGNATURE_PAGE = 200
const TX_BATCH = 1
const TX_PER_RUN = 25
const TX_PAUSE_MS = 350
const METADATA_PER_RUN = 15

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS v3_meta (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS v3_assets (serial INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, minted INTEGER NOT NULL DEFAULT 0,
     owner TEXT, in_escrow INTEGER NOT NULL DEFAULT 0, name TEXT, uri TEXT, collection TEXT, metadata TEXT, metadata_uri TEXT,
     metadata_error TEXT, updated_slot INTEGER, last_signature TEXT)`,
  `CREATE INDEX IF NOT EXISTS v3_assets_owner ON v3_assets (owner)`,
  `CREATE TABLE IF NOT EXISTS v3_events (signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, block_time INTEGER, ok INTEGER NOT NULL,
     kind TEXT NOT NULL, assets TEXT NOT NULL DEFAULT '[]', indexed_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS v3_events_slot ON v3_events (slot DESC)`,
  `CREATE TABLE IF NOT EXISTS v3_transfers (signature TEXT NOT NULL, asset TEXT NOT NULL, serial INTEGER NOT NULL, from_owner TEXT,
     to_owner TEXT, kind TEXT NOT NULL, slot INTEGER NOT NULL, block_time INTEGER, PRIMARY KEY (signature, asset))`,
  `CREATE INDEX IF NOT EXISTS v3_transfers_asset ON v3_transfers (asset, slot DESC)`,
]

export function addresses(config) {
  const program = new PublicKey(config.programId)
  const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, program)[0].toBase58()
  const enc = s => new TextEncoder().encode(s)
  const assets = Array.from({ length: SIZE }, (_, i) => pda(enc('coin'), Uint8Array.of(i + 1)))
  return { program: config.programId, pool: pda(enc('pool')), collection: pda(enc('collection')), assets, serialOf: new Map(assets.map((a, i) => [a, i + 1])) }
}

const limited = reply => [reply].flat().some(r => [429, -32429, -32029].includes(r?.error?.code))

// Public Devnet RPC rate-limits per method; a 429 (HTTP or per call) is retried with backoff.
// Several URLs fail over in order: some public endpoints refuse requests from Cloudflare Workers (HTTP 403).
export function rpcClient(urls, doFetch = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const list = [urls].flat().flatMap(u => String(u).split(',')).map(u => u.trim()).filter(Boolean)
  let id = 0, current = 0
  const sendTo = async (url, body) => {
    for (let attempt = 0; ; attempt++) {
      const response = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const reply = response.status === 429 ? null : response.ok ? await response.json() : null
      if (!response.ok && response.status !== 429) throw new Error(`RPC HTTP ${response.status} from ${new URL(url).host}`)
      if (reply && !limited(reply)) return reply
      if (attempt === 5) throw new Error(`RPC rate limit (429) from ${new URL(url).host}`)
      await wait(1000 * 2 ** attempt)
    }
  }
  const send = async body => {
    let last
    for (let n = 0; n < list.length; n++) {
      const i = (current + n) % list.length
      try { const reply = await sendTo(list[i], body); current = i; return reply } catch (error) { last = error }
    }
    throw last
  }
  const unwrap = reply => { if (reply.error) throw new Error(`RPC ${reply.error.code}: ${reply.error.message}`); return reply.result }
  return {
    call: async (method, params) => unwrap(await send({ jsonrpc: '2.0', id: ++id, method, params })),
    // Sequential single calls: several keyless endpoints reject JSON-RPC batches.
    batch: async calls => {
      const out = []
      for (const [i, [method, params]] of calls.entries()) {
        if (i) await wait(400)
        out.push(unwrap(await send({ jsonrpc: '2.0', id: ++id, method, params })))
      }
      return out
    },
  }
}

const now = () => Date.now()
async function meta(db, key) { return (await db.prepare('SELECT value FROM v3_meta WHERE key = ?').bind(key).first())?.value ?? null }
const setMeta = (db, key, value) => db.prepare('INSERT INTO v3_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value == null ? null : String(value))

export async function ensureSchema(db) { await db.batch(SCHEMA.map(sql => db.prepare(sql))) }

// One run at a time across isolates: a lease row in D1, taken with a conditional upsert.
async function takeLease(db, owner, at) {
  await db.prepare(`INSERT INTO v3_meta (key, value) VALUES ('lease', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value
    WHERE CAST(substr(v3_meta.value, 1, instr(v3_meta.value, ':') - 1) AS INTEGER) < ?`).bind(`${at + LEASE_MS}:${owner}`, at).run()
  return (await meta(db, 'lease'))?.endsWith(':' + owner)
}

// Newest-first pages until the saved cursor, returned oldest first.
async function newSignatures(rpc, address, until) {
  const out = []
  let before
  for (let page = 0; page < 10; page++) {
    const options = { limit: SIGNATURE_PAGE, commitment: 'confirmed', ...(until ? { until } : {}), ...(before ? { before } : {}) }
    const batch = await rpc.call('getSignaturesForAddress', [address, options])
    out.push(...batch)
    if (batch.length < SIGNATURE_PAGE) break
    before = batch.at(-1).signature
  }
  return out.reverse()
}

export async function runIndex({ db, rpc, config, fetchMetadata, clock = now, owner = crypto.randomUUID(), pause = ms => new Promise(r => setTimeout(r, ms)) }) {
  const at = clock()
  await ensureSchema(db)
  if (!(await takeLease(db, owner, at))) return { skipped: true }
  const addr = addresses(config)
  try {
    // 1. New signatures per watched address.
    const seen = new Map()
    const lists = {}
    for (const [name, address] of [['pool', addr.pool], ['collection', addr.collection]]) {
      lists[name] = await newSignatures(rpc, address, await meta(db, 'cursor:' + name))
      for (const s of lists[name]) seen.set(s.signature, s)
    }
    const known = new Set()
    const sigs = [...seen.keys()]
    for (let i = 0; i < sigs.length; i += 90) {
      const chunk = sigs.slice(i, i + 90)
      const rows = (await db.prepare(`SELECT signature FROM v3_events WHERE signature IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all()).results
      rows.forEach(r => known.add(r.signature))
    }
    // Oldest first, at most TX_PER_RUN per run; the rest waits for the next run (reported as backlog).
    const unseen = [...seen.values()].filter(s => !known.has(s.signature)).sort((a, b) => a.slot - b.slot)
    const fresh = unseen.slice(0, TX_PER_RUN)
    const done = new Set(known)

    // 2. Events and transfers, oldest first, with the owner the index knew before each transfer.
    const owners = new Map(((await db.prepare('SELECT id, owner FROM v3_assets').all()).results ?? []).map(r => [r.id, r.owner]))
    const writes = []
    for (let i = 0; i < fresh.length; i += TX_BATCH) {
      const chunk = fresh.slice(i, i + TX_BATCH)
      if (i) await pause(TX_PAUSE_MS)
      const txs = await rpc.batch(chunk.map(s => ['getTransaction', [s.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]]))
      chunk.forEach((s, j) => {
        const tx = txs[j]
        if (!tx) return // not yet visible at this commitment; the cursor stops before it
        done.add(s.signature)
        const read = readTransaction(tx)
        const touched = [...new Set(read.keys.filter(k => addr.serialOf.has(k)))]
        writes.push(db.prepare(`INSERT OR IGNORE INTO v3_events (signature, slot, block_time, ok, kind, assets, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(s.signature, read.slot, read.blockTime, read.ok ? 1 : 0, eventKind(read), JSON.stringify(touched.map(a => addr.serialOf.get(a))), at))
        if (!read.ok) return
        for (const c of read.core) {
          if (!addr.serialOf.has(c.asset)) continue
          const from = c.kind === 'create' ? null : owners.get(c.asset) ?? null
          writes.push(db.prepare(`INSERT OR IGNORE INTO v3_transfers (signature, asset, serial, from_owner, to_owner, kind, slot, block_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(s.signature, c.asset, addr.serialOf.get(c.asset), from, c.owner, c.kind, read.slot, read.blockTime))
          owners.set(c.asset, c.owner)
        }
      })
      if (txs.some(tx => !tx)) break
    }
    // Each address's cursor moves to the newest signature before its first unprocessed one.
    const cursors = {}
    for (const [name, list] of Object.entries(lists)) {
      let last = null
      for (const s of list) { if (!done.has(s.signature)) break; last = s.signature }
      if (last) cursors[name] = last
    }
    const backlog = unseen.length - fresh.filter(s => done.has(s.signature)).length

    // 3. Current chain state for all 100 assets and the pool, in one request.
    const [assets, pool, slot] = await rpc.batch([
      ['getMultipleAccounts', [addr.assets, { encoding: 'base64', commitment: 'confirmed' }]],
      ['getAccountInfo', [addr.pool, { encoding: 'base64', commitment: 'confirmed' }]],
      ['getSlot', [{ commitment: 'confirmed' }]],
    ])
    const stateSlot = assets.context.slot
    assets.value.forEach((account, i) => {
      const id = addr.assets[i], serial = i + 1
      if (!account) {
        writes.push(db.prepare(`INSERT INTO v3_assets (serial, id, minted, owner, in_escrow, updated_slot) VALUES (?, ?, 0, NULL, 0, ?)
          ON CONFLICT(serial) DO UPDATE SET minted = 0, owner = NULL, in_escrow = 0, updated_slot = excluded.updated_slot`).bind(serial, id, stateSlot))
        return
      }
      const asset = decodeAsset(fromBase64(account.data[0]))
      writes.push(db.prepare(`INSERT INTO v3_assets (serial, id, minted, owner, in_escrow, name, uri, collection, updated_slot) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial) DO UPDATE SET minted = 1, owner = excluded.owner, in_escrow = excluded.in_escrow, name = excluded.name,
        uri = excluded.uri, collection = excluded.collection, updated_slot = excluded.updated_slot`)
        .bind(serial, id, asset.owner, asset.owner === addr.pool ? 1 : 0, asset.name, asset.uri, asset.authority.type === 'collection' ? asset.authority.address : null, stateSlot))
    })
    const poolState = pool.value ? decodePool(fromBase64(pool.value.data[0])) : null
    writes.push(
      setMeta(db, 'pool', poolState ? JSON.stringify({ ...poolState, available: poolState.available.toString(), availableSerials: availableSerials(poolState.available, SIZE) }) : null),
      setMeta(db, 'indexed_slot', stateSlot), setMeta(db, 'chain_slot', slot), setMeta(db, 'backlog', backlog), setMeta(db, 'indexed_at', at), setMeta(db, 'last_error', null),
      ...Object.entries(cursors).map(([name, sig]) => setMeta(db, 'cursor:' + name, sig)),
    )
    await db.batch(writes)
    // Last signature per asset, from the transfer history.
    await db.prepare(`UPDATE v3_assets SET last_signature = (SELECT signature FROM v3_transfers t WHERE t.asset = v3_assets.id ORDER BY slot DESC LIMIT 1)`).run()

    // 4. Off-chain metadata for assets whose current URI has not been read.
    const missing = (await db.prepare(`SELECT serial, uri FROM v3_assets WHERE minted = 1 AND uri IS NOT NULL AND (metadata_uri IS NULL OR metadata_uri != uri) LIMIT ?`).bind(METADATA_PER_RUN).all()).results ?? []
    const loaded = await Promise.all(missing.map(async row => {
      try { return [row, JSON.stringify(await fetchMetadata(row.uri)), null] } catch (error) { return [row, null, String(error.message ?? error)] }
    }))
    if (loaded.length) await db.batch(loaded.map(([row, json, error]) =>
      db.prepare('UPDATE v3_assets SET metadata = ?, metadata_uri = ?, metadata_error = ? WHERE serial = ?').bind(json, json ? row.uri : null, error, row.serial)))
    await db.prepare(`UPDATE v3_meta SET value = '0:' WHERE key = 'lease' AND value LIKE ?`).bind('%:' + owner).run()
    return { events: fresh.filter(s => done.has(s.signature)).length, backlog, indexedSlot: stateSlot, chainSlot: slot, metadataLoaded: loaded.filter(l => l[1]).length }
  } catch (error) {
    await db.batch([setMeta(db, 'last_error', String(error.message ?? error)), setMeta(db, 'last_error_at', at)])
    await db.prepare(`UPDATE v3_meta SET value = '0:' WHERE key = 'lease' AND value LIKE ?`).bind('%:' + owner).run()
    throw error
  }
}
