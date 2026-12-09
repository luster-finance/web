import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import bs58 from 'bs58'
import { Keypair } from '@solana/web3.js'
import { CORE_PROGRAM, availableSerials, decodeAsset, decodePool, eventKind, POOL_DISCRIMINATOR, readTransaction } from '../worker/v3/decode.js'
import { addresses, rpcClient, runIndex } from '../worker/v3/indexer.js'
import { handleV3 } from '../worker/v3/api.js'
import { d1FromSqlite } from '../worker/v3/sqlite-d1.js'

const config = { programId: '23zgpnQBPdeDgmb4dukJE9zouBhx2JWpVzaEq6TNdUzf' }
const addr = addresses(config)
const buyer = Keypair.generate().publicKey.toBase58()
const b64 = bytes => Buffer.from(bytes).toString('base64')
const str = s => { const b = Buffer.from(s); const n = Buffer.alloc(4); n.writeUInt32LE(b.length); return Buffer.concat([n, b]) }

function assetBytes(owner, serial) {
  return Buffer.concat([Buffer.from([1]), bs58.decode(owner), Buffer.from([2]), bs58.decode(addr.collection),
    str(`Coin #${serial}`), str(`https://testnet.luster.finance/inventory/v3/${String(serial).padStart(2, '0')}.json`), Buffer.from([0])])
}
function poolBytes(available, queue, settled) {
  const avail = Buffer.alloc(16); avail.writeBigUInt64LE(available & ((1n << 64n) - 1n)); avail.writeBigUInt64LE(available >> 64n, 8)
  const len = Buffer.alloc(4); len.writeUInt32LE(queue.length)
  return Buffer.concat([Buffer.from(POOL_DISCRIMINATOR), Buffer.alloc(32), Buffer.from([100, settled]), Buffer.alloc(32), avail, len, ...queue.map(q => bs58.decode(q))])
}
const ALL = (1n << 100n) - 1n
const fakeSig = tag => bs58.encode(Buffer.concat([Buffer.from(tag), Buffer.alloc(64 - tag.length, 7)]))

// A chain the test controls: owners per serial, a pool, and transactions per address.
function fakeChain() {
  const owners = Array.from({ length: 100 }, () => addr.pool)
  const chain = { owners, available: ALL, settled: 0, slot: 1000, txs: [], calls: 0 }
  const tx = (signature, slot, logs, instructions, keys) => ({ signature, slot, json: {
    slot, blockTime: 1_800_000_000 + slot, meta: { err: null, logMessages: logs, innerInstructions: [{ index: 0, instructions }], loadedAddresses: { writable: [], readonly: [] } },
    transaction: { message: { accountKeys: keys, instructions: [] } } } })
  chain.seed = () => {
    const keys = [addr.pool, addr.collection, CORE_PROGRAM, ...addr.assets]
    chain.txs.push(tx(fakeSig('seed'), 900, ['Program log: Instruction: Seed'],
      addr.assets.map((_, i) => ({ programIdIndex: 2, accounts: [i + 3, 1, 0, 0, 0], data: bs58.encode(Buffer.from([20])) })), keys))
  }
  // Transactions that touch the collection but move no asset (for paging tests).
  chain.noise = n => {
    for (let i = 0; i < n; i++) chain.txs.push(tx(fakeSig('noise' + i), ++chain.slot, [], [], [addr.collection, addr.pool]))
  }
  chain.settle = serial => {
    chain.slot += 10
    owners[serial - 1] = buyer
    chain.available &= ~(1n << BigInt(serial - 1)); chain.settled++
    const keys = [buyer, addr.pool, addr.collection, CORE_PROGRAM, addr.assets[serial - 1]]
    chain.txs.push(tx(fakeSig('settle' + serial), chain.slot, ['Program log: Instruction: Settle'],
      [{ programIdIndex: 3, accounts: [4, 2, 0, 1, 0], data: bs58.encode(Buffer.from([14])) }], keys))
    return chain.txs.at(-1).signature
  }
  const handlers = {
    getSignaturesForAddress: ([address, { until, before, limit = 1000 }]) => {
      let list = chain.txs.filter(t => t.json.transaction.message.accountKeys.includes(address)).sort((a, b) => b.slot - a.slot || (a.signature < b.signature ? 1 : -1))
      if (before) list = list.slice(list.findIndex(t => t.signature === before) + 1)
      const stop = until ? list.findIndex(t => t.signature === until) : -1
      return (stop >= 0 ? list.slice(0, stop) : list).slice(0, limit).map(t => ({ signature: t.signature, slot: t.slot, err: null }))
    },
    getTransaction: ([sig]) => chain.txs.find(t => t.signature === sig)?.json ?? null,
    getMultipleAccounts: () => ({ context: { slot: chain.slot }, value: owners.map((o, i) => ({ data: [b64(assetBytes(o, i + 1)), 'base64'] })) }),
    getAccountInfo: () => ({ context: { slot: chain.slot }, value: { data: [b64(poolBytes(chain.available, Array(chain.settled).fill(buyer), chain.settled)), 'base64'] } }),
    getSlot: () => chain.slot + 3,
  }
  chain.rpc = {
    call: async (method, params) => { chain.calls++; return handlers[method](params) },
    batch: async calls => { chain.calls++; return calls.map(([m, p]) => handlers[m](p)) },
  }
  return chain
}
const fetchMetadata = async uri => ({ name: 'Coin ' + uri.match(/(\d+)\.json$/)[1], attributes: [{ trait_type: 'Serial', value: Number(uri.match(/(\d+)\.json$/)[1]) }] })
const setup = () => {
  const db = d1FromSqlite(new Database(':memory:'))
  const chain = fakeChain()
  let t = 1_000_000
  const run = () => runIndex({ db, rpc: chain.rpc, config, fetchMetadata, clock: () => (t += 1000), pause: async () => {} })
  return { db, chain, run, env: { INDEX_DB: db, V3_PROGRAM_ID: config.programId } }
}
const api = async (env, path, at = 2_000_000_000_000) => (await handleV3(new Request('http://x/api/v3' + path), env, null, at)).body

describe('decoders', () => {
  test('Core AssetV1 owner, collection, name and URI', () => {
    const a = decodeAsset(assetBytes(buyer, 7))
    expect(a).toEqual({ owner: buyer, authority: { type: 'collection', address: addr.collection }, name: 'Coin #7', uri: 'https://testnet.luster.finance/inventory/v3/07.json' })
    expect(() => decodeAsset(Buffer.from([2, 0]))).toThrow()
  })
  test('pool availability bitmask and queue', () => {
    const p = decodePool(poolBytes(ALL & ~(1n << 9n), [buyer], 0))
    expect(p.seeded).toBe(100)
    expect(p.pending).toBe(1)
    expect(availableSerials(p.available, 100)).toHaveLength(99)
    expect(availableSerials(p.available, 100)).not.toContain(10)
  })
  test('transactions: inner Core transfers and program instruction names', () => {
    const chain = fakeChain()
    chain.settle(10)
    const read = readTransaction(chain.txs[0].json)
    expect(read.core).toEqual([{ kind: 'transfer', asset: addr.assets[9], owner: buyer }])
    expect(eventKind(read)).toBe('settle')
  })
})

describe('index runs', () => {
  test('first run indexes 100 assets in escrow, metadata and seed events', async () => {
    const { chain, run, env } = setup()
    chain.seed()
    const r = await run()
    expect(r.indexedSlot).toBe(1000)
    const inv = await api(env, '/inventory?limit=50')
    expect(inv.counts).toEqual({ size: 100, indexed: 100, minted: 100, inEscrow: 100, claimed: 0 })
    expect(inv.pages).toBe(2)
    expect(inv.items[0]).toMatchObject({ serial: 1, owner: addr.pool, inEscrow: true, metadata: { name: 'Coin 01' } })
    expect((await api(env, '/assets/1')).history).toEqual([expect.objectContaining({ kind: 'create', from: null, to: addr.pool })])
  })
  test('a settle moves the asset out of escrow, with a transfer row and the right previous owner', async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const sig = chain.settle(10)
    expect((await api(env, '/tx/' + sig)).indexed).toBe(false)
    await run()
    const tx = await api(env, '/tx/' + sig)
    expect(tx.indexed).toBe(true)
    expect(tx.transfers).toEqual([{ asset: addr.assets[9], serial: 10, from: addr.pool, to: buyer, kind: 'transfer', slot: 1010 }])
    const inv = await api(env, '/inventory?status=claimed')
    expect(inv.total).toBe(1)
    expect(inv.items[0]).toMatchObject({ serial: 10, owner: buyer, inEscrow: false, lastSignature: sig })
    expect((await api(env, `/inventory?owner=${buyer}`)).total).toBe(1)
    expect((await api(env, '/inventory?status=escrow')).total).toBe(99)
    expect((await api(env, '/inventory')).index.pool.pending).toBe(0)
  })
  test('cursors: a second run with nothing new reads no transactions again', async () => {
    const { chain, run } = setup()
    chain.seed()
    await run()
    expect((await run()).events).toBe(0)
  })
  test('one run at a time: a held lease skips the run', async () => {
    const { db, chain, run } = setup()
    chain.seed()
    await run()
    await db.prepare(`UPDATE v3_meta SET value = ? WHERE key = 'lease'`).bind(`${Date.now() * 10}:someone-else`).run()
    expect((await run()).skipped).toBe(true)
  })
  test('index status exposes age and errors instead of hiding them', async () => {
    const { chain, run, env, db } = setup()
    chain.seed()
    await run()
    chain.rpc.batch = async () => { throw new Error('RPC HTTP 503') }
    chain.settle(3)
    await expect(run()).rejects.toThrow('503')
    const inv = await api(env, '/inventory')
    expect(inv.index.lastError).toBe('RPC HTTP 503')
    expect(inv.index.ageMs).toBeGreaterThan(0)
    expect(inv.counts.inEscrow).toBe(100) // still the last good state, labelled by its slot
    void db
  })
  test('state first: owners update even when history reads are rate-limited, and history resumes later', async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const sig = chain.settle(7)
    const batch = chain.rpc.batch
    chain.rpc.batch = async calls => { if (calls[0][0] === 'getTransaction') throw new Error('RPC rate limit (429) from x'); return batch(calls) }
    const r = await run()
    expect(r.historyError).toContain('429')
    let inv = await api(env, `/inventory?owner=${buyer}`)
    expect(inv.items.map(i => i.serial)).toEqual([7]) // owner already current from getMultipleAccounts
    expect(inv.index.historyError).toContain('429')
    expect(inv.index.backlog).toBe(1)
    expect((await api(env, '/tx/' + sig)).indexed).toBe(false)
    chain.rpc.batch = batch
    await run()
    inv = await api(env, '/inventory')
    expect(inv.index.historyError).toBe(null)
    expect((await api(env, '/tx/' + sig)).transfers[0]).toMatchObject({ from: addr.pool, to: buyer })
  })
  test('history follows at most a few transactions per run', async () => {
    const { chain, run } = setup()
    chain.seed()
    await run()
    for (const serial of [3, 4, 5, 6, 8, 9]) chain.settle(serial)
    expect((await run()).backlog).toBe(2)
    expect((await run()).backlog).toBe(0)
  })
  test('POST /refresh does not run again within a minute of the last run', async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const { indexedAt } = (await api(env, '/inventory')).index
    const r = await handleV3(new Request('http://x/api/v3/refresh', { method: 'POST' }), env, null, indexedAt + 10_000)
    expect(r.body.result).toEqual({ skipped: 'fresh' })
  })
  test('a capped signature scan resumes next run and never skips older signatures', async () => {
    const { chain, run, db } = setup()
    chain.seed()
    await run()
    chain.noise(650) // more than 3 pages of 200 per run
    const sig = chain.settle(9)
    let r = await run()
    expect(r.scanning).toBe(true)
    expect(r.events).toBe(0) // nothing is processed until the scan has reached the old cursor
    for (let i = 0; i < 200 && (r.scanning || r.backlog); i++) r = await run()
    expect(r).toMatchObject({ scanning: false, backlog: 0 })
    expect((await db.prepare('SELECT COUNT(*) AS n FROM v3_events').first()).n).toBe(1 + 650 + 1)
    const t = await db.prepare('SELECT from_owner, to_owner FROM v3_transfers WHERE signature = ?').bind(sig).first()
    expect(t).toEqual({ from_owner: addr.pool, to_owner: buyer })
  })
  test('a transaction the RPC never returns is skipped after a bounded number of runs, not forever', async () => {
    const { chain, run, env } = setup()
    chain.seed()
    await run()
    const lost = chain.settle(4)
    const later = chain.settle(5)
    const batch = chain.rpc.batch
    chain.rpc.batch = async calls => calls[0][0] === 'getTransaction' && calls[0][1][0] === lost ? [null] : batch(calls)
    for (let i = 0; i < 4; i++) expect((await run()).events).toBe(0) // waits, keeping order
    const r = await run()
    expect(r.historyError).toContain('recorded as unavailable')
    expect((await api(env, '/tx/' + later)).indexed).toBe(true)
    expect((await api(env, '/tx/' + lost)).event).toMatchObject({ kind: 'unavailable', ok: false })
    expect(r.backlog).toBe(0)
  })
  test('a run that lost its lease cannot overwrite the newer run', async () => {
    const { chain, run, env, db } = setup()
    chain.seed()
    await run()
    const { indexedSlot } = (await api(env, '/inventory')).index
    const batch = chain.rpc.batch
    chain.rpc.batch = async calls => {
      const out = await batch(calls)
      // Another run takes over while this one is reading chain state.
      if (calls[0][0] === 'getMultipleAccounts') await db.prepare(`UPDATE v3_meta SET value = '99999999999999:other' WHERE key = 'lease'`).run()
      return out
    }
    chain.slot += 50
    await expect(run()).rejects.toThrow()
    expect((await api(env, '/inventory')).index.indexedSlot).toBe(indexedSlot)
  })
  test('failing metadata is retried later and does not block other assets', async () => {
    const db = d1FromSqlite(new Database(':memory:'))
    const chain = fakeChain()
    chain.seed()
    let t = 1_000_000
    const broken = new Set(Array.from({ length: 15 }, (_, i) => i + 1))
    const fetchMetadata = async uri => { const n = Number(uri.match(/(\d+)\.json$/)[1]); if (broken.has(n)) throw new Error('HTTP 500'); return { name: 'Coin ' + n, attributes: [] } }
    const run = () => runIndex({ db, rpc: chain.rpc, config, fetchMetadata, clock: () => (t += 1000), pause: async () => {} })
    await run()
    await run()
    const ok = (await db.prepare('SELECT COUNT(*) AS n FROM v3_assets WHERE metadata IS NOT NULL').first()).n
    expect(ok).toBe(15) // serials 16..30, not the same failing 15 again
    const failed = await db.prepare('SELECT metadata_error, metadata_retry_at FROM v3_assets WHERE serial = 1').first()
    expect(failed.metadata_error).toBe('HTTP 500')
    expect(failed.metadata_retry_at).toBeGreaterThan(t - 2000)
  })
  test('rejects bad paging and owner input', async () => {
    const { env } = setup()
    await expect(handleV3(new Request('http://x/api/v3/inventory?limit=500'), env, null)).rejects.toThrow('limit')
    await expect(handleV3(new Request('http://x/api/v3/inventory?owner=nope'), env, null)).rejects.toThrow('owner')
  })
})

describe('RPC client', () => {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  test('fails over to the next URL on a retryable JSON-RPC error in an HTTP 200 reply', async () => {
    const seen = []
    const fetch = async url => { seen.push(new URL(url).host); return url.includes('first') ? reply(200, { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'internal' } }) : reply(200, { jsonrpc: '2.0', id: 1, result: 42 }) }
    expect(await rpcClient('https://first.example,https://second.example', fetch, async () => {}).call('getSlot', [])).toBe(42)
    expect(seen).toEqual(['first.example', 'second.example'])
  })
  test('a non-retryable JSON-RPC error is returned as an error, not failed over', async () => {
    const fetch = async () => reply(200, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'invalid params' } })
    await expect(rpcClient('https://a.example,https://b.example', fetch, async () => {}).call('getSlot', [])).rejects.toThrow('-32602')
  })
})
