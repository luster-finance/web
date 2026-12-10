// The Demo Collection read API (/api/*) answered from the Luster indexer instead of the D1 index. Same paths and
// the same response shapes as worker/inventory/api.ts, so the pages read one contract whichever backend is configured.
// The answers add `index.live`: the cursor to open the live feed at, and whether trading is enabled.
import { metadata, metadataUrl } from "../../src/inventory/metadata.ts"
import { IndexerError, readAll, type Indexer } from "../indexer/client.ts"
import { NATIVE_MINT, type Draw, type Head, type Prize, type Sale } from "../indexer/model.ts"
import { Invalid, NotFound } from "./api.ts"
import { eventKind, readTransaction } from "./decode.ts"
import { rpcClient, SIZE } from "./indexer.ts"
import type { ChainTransaction } from "./types.ts"

export interface InventoryAddresses {
  program: string
  pool: string
  collection: string
  assets: string[]
  serialOf: Map<string, number>
}
export interface LiveOptions {
  trading: boolean
  machine?: string
  rpc?: string
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const isAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)

function page(params: URLSearchParams) {
  const p = Number(params.get("page") ?? 1),
    l = Number(params.get("limit") ?? DEFAULT_LIMIT)
  if (!Number.isInteger(p) || p < 1 || !Number.isInteger(l) || l < 1 || l > MAX_LIMIT)
    throw new Invalid(`page must be 1 or more and limit 1 to ${MAX_LIMIT}`)
  return { page: p, limit: l, offset: (p - 1) * l }
}

const assetView = (a: InventoryAddresses, prize: Prize, head: Head | null) => ({
  serial: prize.serial,
  id: prize.id,
  minted: true,
  owner: prize.owner,
  inEscrow: prize.owner === a.pool,
  name: prize.name,
  uri: metadataUrl(prize.serial),
  collection: a.collection,
  metadata: metadata(prize.serial),
  metadataError: null,
  updatedSlot: head?.slot ?? null,
})

// The indexer commits a block before it notifies, so a snapshot is current at its head: no age, no backlog.
const status = (
  head: Head | null,
  cursor: number,
  at: number,
  options: LiveOptions,
  pool: { pending: number; availableSerials: number[] } | null,
) => ({
  indexedSlot: head?.slot ?? null,
  indexedAt: at,
  ageMs: 0,
  running: false,
  backlog: 0,
  historyError: null,
  scanning: false,
  lastError: null,
  lastErrorAt: null,
  pool,
  live: { cursor, trading: options.trading },
})

/** The draw that handed out `asset`, as the transfer the pages list. */
const awarded = (a: InventoryAddresses, draw: Draw) => ({
  signature: draw.signature,
  kind: "transfer",
  slot: draw.updatedSlot,
  blockTime: null,
  from: a.pool,
  to: draw.buyer,
})
const sold = (sale: Sale) => ({
  signature: sale.signature,
  kind: "sale",
  slot: sale.slot,
  blockTime: Number(sale.timestamp) || null,
  from: sale.seller,
  to: sale.buyer,
  price: sale.price,
})

export async function handleLiveInventory(
  request: Request,
  indexer: Indexer,
  a: InventoryAddresses,
  options: LiveOptions,
  at = Date.now(),
) {
  const url = new URL(request.url)
  const route = url.pathname.replace(/^\/api/, "")
  const base = {
    edition: "Demo",
    network: "devnet",
    program: a.program,
    pool: a.pool,
    collection: a.collection,
  }
  try {
    if (route === "/inventory" && request.method === "GET") {
      const { page: p, limit, offset } = page(url.searchParams)
      const filter = url.searchParams.get("status") ?? "all"
      const owner = url.searchParams.get("owner")
      if (!["all", "escrow", "claimed"].includes(filter))
        throw new Invalid("status must be all, escrow or claimed")
      if (owner && !isAddress(owner)) throw new Invalid("owner must be a Solana address")
      const target = options.machine || a.pool
      const selected = target !== a.pool
      const editionPool = indexer.pool(a.pool)
      const editionPrizes = readAll((paging) => indexer.prizes(a.pool, paging), 2)
      const [pool, prizes, odds, machine, registry] = await Promise.all([
        editionPool,
        editionPrizes,
        indexer.odds(target),
        selected ? indexer.pool(target) : editionPool,
        selected ? readAll((paging) => indexer.prizes(target, paging), Infinity) : editionPrizes,
      ])
      if (selected && machine.data.kind !== "weighted")
        throw new IndexerError("The configured machine is not a weighted pool", 502)

      const all = prizes.data
        .filter((prize) => a.serialOf.get(prize.id) === prize.serial)
        .sort((x, y) => x.serial - y.serial)
      const inEscrow = all.filter((prize) => prize.owner === a.pool).length
      const rows = all.filter(
        (prize) =>
          (filter === "all" || (filter === "escrow") === (prize.owner === a.pool)) &&
          (!owner || prize.owner === owner),
      )
      return {
        status: 200,
        body: {
          ...base,
          // The older of the two cursors: the feed then replays anything committed between the two reads.
          index: {
            ...status(
              prizes.head,
              Math.min(pool.cursor, prizes.cursor, odds.cursor, machine.cursor, registry.cursor),
              at,
              options,
              {
                pending: pool.data.requested - pool.data.settled,
                availableSerials: all
                  .filter((prize) => prize.available)
                  .map((prize) => prize.serial),
              },
            ),
            // What the pool's own machine publishes: tier weights, each prize's tier and declared value, and
            // the ticket currency those values are in. Nothing here comes from the site's demo table.
            machine: {
              ticket: machine.data.ticket,
              decimals: machine.data.config?.decimals ?? null,
              tiers: odds.data.map(({ id, weight, remaining, numerator, denominator }) => ({
                id,
                weight,
                remaining,
                numerator,
                denominator,
              })),
              prizes: (selected ? registry.data : all).map((prize) => ({
                // A weighted registry position is local to a tier. Only the asset address identifies an Edition serial.
                serial: a.serialOf.get(prize.id) ?? null,
                ...(selected ? { available: prize.available } : {}),
                tier: prize.tier,
                declared: prize.declaredValue ?? null,
              })),
            },
          },
          counts: {
            size: SIZE,
            indexed: all.length,
            minted: all.length,
            inEscrow,
            claimed: all.length - inEscrow,
          },
          page: p,
          limit,
          total: rows.length,
          pages: Math.max(1, Math.ceil(rows.length / limit)),
          items: rows
            .slice(offset, offset + limit)
            .map((prize) => assetView(a, prize, prizes.head)),
        },
      }
    }

    const assetMatch = /^\/assets\/(\d{1,3})$/.exec(route)
    if (assetMatch && request.method === "GET") {
      const serial = Number(assetMatch[1])
      if (serial < 1 || serial > SIZE) throw new NotFound("No such serial")
      const id = a.assets[serial - 1]
      const [prize, draws, sales] = await Promise.all([
        indexer.prize(id),
        readAll((paging) => indexer.draws(a.pool, paging), 2),
        // Prices are shown in SOL, so only SOL sales are listed.
        readAll((paging) => indexer.sales({ asset: id, mint: NATIVE_MINT }, paging), 2),
      ])
      const draw = draws.data.find((d) => d.asset === id && d.status === "settled")
      const head = prize?.head ?? draws.head
      return {
        status: 200,
        body: {
          ...base,
          index: status(
            head,
            Math.min(prize?.cursor ?? draws.cursor, draws.cursor, sales.cursor),
            at,
            options,
            null,
          ),
          asset: prize
            ? assetView(a, prize.data, head)
            : { serial, id, minted: false, indexed: false },
          // Newest first, like the D1 index: sales, then the draw that took the coin out of the pool.
          history: [
            ...sales.data
              .filter((sale) => sale.mint === NATIVE_MINT)
              .map(sold)
              .reverse(),
            ...(draw ? [awarded(a, draw)] : []),
          ],
        },
      }
    }

    const tx = /^\/tx\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(route)
    if (tx && request.method === "GET" && options.rpc) {
      const signature = tx[1]
      const [pool, raw] = await Promise.all([
        indexer.pool(a.pool),
        rpcClient(options.rpc).call("getTransaction", [
          signature,
          { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
        ]) as Promise<ChainTransaction | null>,
      ])
      // The indexer's high-water mark distinguishes a confirmed transaction from one it has caught up to.
      const read = raw && pool.head && raw.slot <= pool.head.slot ? readTransaction(raw) : null
      const indexed = !!read && (read.keys.includes(a.pool) || read.keys.includes(a.collection))
      const event =
        indexed && read
          ? {
              signature,
              slot: read.slot,
              blockTime: read.blockTime,
              ok: read.ok,
              kind: eventKind(read),
              serials: [...new Set(read.keys.flatMap((key) => a.serialOf.get(key) ?? []))],
            }
          : null
      const transfers =
        indexed && read?.ok
          ? read.core.flatMap((c) => {
              const serial = a.serialOf.get(c.asset)
              return serial
                ? [
                    {
                      asset: c.asset,
                      serial,
                      from: event?.kind === "settle" ? a.pool : null,
                      to: c.owner,
                      kind: c.kind,
                      slot: read.slot,
                    },
                  ]
                : []
            })
          : []
      return {
        status: 200,
        body: {
          ...base,
          index: status(pool.head, pool.cursor, at, options, null),
          indexed,
          event,
          transfers,
        },
      }
    }

    if (route === "/events" && request.method === "GET") {
      const { page: p, limit } = page(url.searchParams)
      const recent = await indexer.recentDraws(100)
      const items = recent.data
        .filter((d) => d.pool === a.pool && d.status === "settled" && d.asset)
        .sort((x, y) => y.updatedSlot - x.updatedSlot)
        .map((d) => ({
          signature: d.signature,
          slot: d.updatedSlot,
          blockTime: null,
          ok: true,
          kind: "settle",
          serials: [a.serialOf.get(d.asset!)].filter((n) => n != null),
        }))
      return {
        status: 200,
        body: {
          ...base,
          index: status(recent.head, recent.cursor, at, options, null),
          page: p,
          limit,
          total: items.length,
          pages: Math.max(1, Math.ceil(items.length / limit)),
          items: items.slice((p - 1) * limit, p * limit),
        },
      }
    }

    // The indexer follows the chain by itself: there is no run to ask for.
    if (route === "/refresh" && request.method === "POST")
      return { status: 200, body: { ...base, result: { skipped: "live" } } }
  } catch (error) {
    if (error instanceof IndexerError) return unavailable(error)
    throw error
  }
  throw new NotFound("Not found")
}

export function unavailable(error: IndexerError) {
  console.error("indexer", error.status, error.message)
  return {
    status: error.status === 503 ? 503 : 502,
    body: {
      error:
        error.status === 503
          ? "The index is catching up with the chain. Try again in a moment."
          : "The index could not answer. Try again in a moment.",
      code: "upstream",
    },
  }
}
