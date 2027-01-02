import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test"

import { Connection, PublicKey } from "@solana/web3.js"
import bs58 from "bs58"

import { gachaProgram } from "../src/contracts/idl/sdk/gacha.mts"
import { PURCHASE_READ_MS, purchaseFlow, SLOW_PURCHASE_READ_MS } from "../src/gacha/purchase"
import { purchaseChain } from "../src/gacha/purchase-chain"
import { fetchPublishedProof } from "../src/gacha/purchase-evidence"
import { purchaseRecord, type OpenPurchase } from "../src/gacha/purchase-record"
import { purchaseView, type PurchaseState } from "../src/gacha/purchase-view"
import { publishedProof } from "../worker/ecvrf-proofs"

const keyOf = (byte: number) =>
  new PublicKey(Uint8Array.from({ length: 32 }, () => byte)).toBase58()
const buyer = keyOf(11)
const open: OpenPurchase = {
  ticket: keyOf(12),
  signature: bs58.encode(new Uint8Array(64).fill(13)),
  requestId: "11".repeat(16),
  paid: 120_000,
  lastValidBlockHeight: 399_000_150,
}
const success = {
  slot: 431_760_000,
  confirmations: null,
  err: null,
  confirmationStatus: "finalized",
}
const context = { slot: 432_000_100 }
const pages: AbortController[] = []
const pending = new Set<() => void>()
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
async function advance(ms: number) {
  jest.advanceTimersByTime(ms)
  await flush()
}

beforeEach(() => jest.useFakeTimers())
afterEach(async () => {
  for (const page of pages.splice(0)) page.abort()
  for (const end of pending) end()
  await flush()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function fixture() {
  let raw: string | null = null
  const storage = {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      raw = value
    },
  }
  let denied = false
  const alone = async (_key: string, update: () => boolean) => {
    if (denied) throw new Error("Unavailable")
    return update()
  }
  const record = () => purchaseRecord(storage, { buyer, program: gachaProgram.toBase58() }, alone)
  return {
    storage,
    record,
    holdUpdates() {
      denied = true
      return () => {
        denied = false
      }
    },
  }
}

function visit(
  f: ReturnType<typeof fixture>,
  options: {
    beforeWatch?: () => void
    deadline?: number
    finalAt?: number
    mode?: "positive" | "slow" | "pending"
    closeAtPool?: () => void | Promise<void>
    proofError?: boolean
    stopBeforeHeaders?: boolean
    poll?: boolean
    restore?: boolean
    onProof?: () => void
  } = {},
) {
  const page = new AbortController()
  pages.push(page)
  const record = f.record()
  const restored = record.read().open ?? open
  let state: PurchaseState | undefined
  const calls = { buy: 0, quote: 0, wallet: 0, send: 0 }
  const events: string[] = []
  const connection = (signal?: AbortSignal) => {
    const rpcFetch = async (_url: unknown, init?: RequestInit) => {
      signal?.throwIfAborted()
      if (typeof init?.body !== "string") throw new Error("Expected JSON-RPC request")
      const { method, id, params } = JSON.parse(init.body)
      const reply = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id, result })
      const accounts = { context, value: [null, null] }
      switch (method) {
        case "getMultipleAccounts":
          if (!params[1]?.minContextSlot || !["positive", "slow"].includes(options.mode ?? ""))
            return new Response(reply(accounts))
          events.push("request")
          if (options.stopBeforeHeaders) {
            return new Promise<Response>((_, reject) => {
              const end = (reason?: unknown) => {
                pending.delete(cleanup)
                signal?.removeEventListener("abort", aborted)
                reject(reason)
              }
              const cleanup = () => end(new Error("Test finished"))
              const aborted = () => {
                events.push("abort", "closed")
                end(signal?.reason)
              }
              pending.add(cleanup)
              signal?.addEventListener("abort", aborted, { once: true })
            })
          }
          return new Response(
            new ReadableStream({
              start(body) {
                events.push("headers")
                const text = reply(accounts)
                let timer: ReturnType<typeof setTimeout> | undefined
                const finish = () => {
                  clearTimeout(timer)
                  pending.delete(cleanup)
                  signal?.removeEventListener("abort", aborted)
                }
                const cleanup = () => {
                  finish()
                  body.error(new Error("Test finished"))
                }
                const aborted = () => {
                  finish()
                  events.push("abort", "closed")
                  body.error(signal?.reason)
                }
                pending.add(cleanup)
                signal?.addEventListener("abort", aborted, { once: true })
                body.enqueue(new TextEncoder().encode(text.slice(0, 8)))
                if (options.finalAt !== undefined)
                  timer = setTimeout(() => {
                    finish()
                    body.enqueue(new TextEncoder().encode(text.slice(8)))
                    body.close()
                    events.push("reply", "closed")
                  }, options.finalAt)
              },
            }),
          )
        case "getSlot":
          return new Response(reply(context.slot))
        case "getSignaturesForAddress":
          return new Response(reply([]))
        case "getTransaction":
          return new Response(reply(null))
        case "getSignatureStatuses":
          return new Response(
            reply({ context, value: [options.mode === "positive" ? success : null] }),
          )
        case "getEpochInfo":
          return new Response(
            reply({
              absoluteSlot: 432_000_000,
              blockHeight: options.mode === "pending" ? open.lastValidBlockHeight : 399_230_000,
              epoch: 1,
              slotIndex: 1,
              slotsInEpoch: 432_000,
            }),
          )
        case "sendTransaction":
          calls.send++
          throw new Error("Unexpected send")
        default:
          throw new Error("Unexpected request: " + method)
      }
    }
    return new Connection("http://rpc.invalid", {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
      fetch: Object.assign(rpcFetch, { preconnect: fetch.preconnect }),
    })
  }
  const services = purchaseChain({
    connection: connection(),
    readConnection: ({ signal }) => connection(signal),
    buyer,
    genesisHash: "fixture",
    price: open.paid,
    record,
    active: () => !page.signal.aborted,
    signal: page.signal,
    canSign: async () => true,
    embeddedWallet: () => false,
    isCancellation: () => false,
    lock: (_key, run) => run(),
    quote: async () => {
      calls.quote++
      throw new Error("Fixture quote only")
    },
    signTransaction: async () => {
      calls.wallet++
      throw new Error("Unexpected wallet")
    },
    readPublished: options.proofError
      ? fetchPublishedProof
      : async () => {
          options.onProof?.()
          return { kind: "missing" }
        },
  })
  const refunds: string[] = []
  const deliveries: string[] = []
  const waits: number[] = []
  options.beforeWatch?.()
  const flow = purchaseFlow({
    price: open.paid,
    signal: page.signal,
    start:
      options.restore === false
        ? {}
        : {
            own: {
              stage: "sent",
              ticket: restored.ticket,
              signature: restored.signature,
              paid: restored.paid,
              unread: options.deadline === SLOW_PURCHASE_READ_MS,
            },
          },
    services: {
      ...services,
      buy(args) {
        calls.buy++
        return services.buy(args)
      },
      async readPool() {
        await options.closeAtPool?.()
        return "open"
      },
      readIntake: async () => "open",
      readCost: async () => 10,
      canPay: async () => true,
      embeddedSession: () => false,
    },
    onChange: (next) => {
      if (next.after?.kind === "refunded" && state?.after?.kind !== "refunded")
        refunds.push("refund")
      state = next
    },
    onDelivered: (result) => deliveries.push(result.ticket),
    onShort: () => {},
    sleep: (ms) => {
      waits.push(ms)
      return new Promise((resolve) => {
        if (options.poll) setTimeout(resolve, ms)
      })
    },
  })
  return {
    view: () => purchaseView(state!),
    state: () => state!,
    events,
    calls,
    refunds,
    deliveries,
    waits,
    press: (...args: Parameters<typeof flow.draw>) => flow.draw(...args),
    refresh: () => flow.check(),
    resume: () => flow.resume(),
    leave: () => page.abort(),
  }
}

for (const deadline of [PURCHASE_READ_MS, SLOW_PURCHASE_READ_MS]) {
  for (const stopBeforeHeaders of [true, false])
    test.each([true, false])("purchase reads handle their deadline (%s)", async (confirmed) => {
      const f = fixture()
      await f.record().open({ ...open, ...(confirmed && { confirmed: true }) })
      const tab = visit(f, {
        deadline,
        mode: confirmed ? "slow" : "positive",
        stopBeforeHeaders,
        finalAt: deadline + 1_000,
      })
      await flush()
      await advance(deadline)
      const start = stopBeforeHeaders ? ["request"] : ["request", "headers"]
      expect(tab.events).toEqual(confirmed ? [...start, "abort", "closed"] : start)
      await advance(1_000)
      if (!confirmed && !stopBeforeHeaders) {
        expect(tab.events).toEqual([...start, "reply", "closed"])
        expect(f.record().read().open?.confirmed).toBe(true)
      }
      expect(tab.calls).toEqual({ buy: 0, quote: 0, wallet: 0, send: 0 })
    })
}

test.each([false, true])(
  "purchase record reconciliation after another update (%s)",
  async (keepOpen) => {
    const f = fixture()
    const record = f.record()
    const replacement = { ...open, ticket: keyOf(19), confirmed: true } as const
    await record.open(open)
    let later = false
    let saved: Promise<boolean> | undefined
    const tab = visit(f, {
      poll: true,
      get mode() {
        return later ? undefined : "pending"
      },
      onProof() {
        saved ??= keepOpen ? record.open(open) : record.close(replacement.ticket)
      },
    })
    await flush()
    expect(tab.view().step).toBe("confirming")
    await record.open(replacement)
    later = true
    await advance(2_500)
    expect(await saved).toBe(true)
    await advance(2_500)
    expect(tab.view().notice?.about).toBe("resultUnavailable")
    expect(record.read().open).toEqual(keepOpen ? { ...open, confirmed: true } : undefined)
    expect(tab.calls).toEqual({ buy: 0, quote: 0, wallet: 0, send: 0 })
  },
)

test.each([PURCHASE_READ_MS, SLOW_PURCHASE_READ_MS])(
  "purchase reads can finish later (%s)",
  async (deadline) => {
    const f = fixture()
    const record = f.record()
    await record.open(open)
    const tab = visit(f, {
      beforeWatch() {
        f.storage.setItem(
          record.key,
          JSON.stringify({
            open: { ...open, ticket: keyOf(19), confirmed: true },
            results: [],
            refunds: [],
          }),
        )
      },
      deadline,
      mode: "slow",
      finalAt: deadline + 1_000,
    })
    await flush()
    await advance(deadline)
    expect(tab.events).toEqual(["request", "headers"])
    await advance(1_000)
    expect(tab.events).toEqual(["request", "headers", "reply", "closed"])
  },
)

const recordCases = [
  "confirmed",
  "refund",
  "result",
  "changed",
  "read",
  "write",
  "open",
  "lock",
  "record",
  "history",
  "proof",
] as const
for (const [index, kind] of recordCases.entries())
  test(`purchase record reconciliation ${index + 1}`, async () => {
    const f = fixture()
    await f.record().open(open)
    const other = f.record()
    const newer = {
      ...open,
      signature: bs58.encode(new Uint8Array(64).fill(21)),
      ticket: keyOf(19),
    }
    let restore = () => {}
    if (kind === "proof") {
      const fetcher = (path: string) =>
        publishedProof(new Request(`http://127.0.0.1${path}`), {
          get: async () => {
            throw new Error("Unavailable")
          },
          head: async () => null,
        })
      spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(fetcher as typeof fetch, { preconnect: fetch.preconnect }),
      )
    }
    if (kind === "read" || kind === "write" || kind === "record" || kind === "lock")
      spyOn(globalThis, "reportError").mockImplementation(() => {})
    let updated = false
    const tab = visit(f, {
      poll: true,
      proofError: kind === "proof",
      async closeAtPool() {
        if (updated) return
        updated = true
        if (kind === "confirmed") await other.confirm(open.signature)
        if (kind === "refund")
          await other.close(open.ticket, {
            refunded: {
              paid: open.paid,
              at: 1,
              ticket: open.ticket,
              purchaseSignature: open.signature,
            },
          })
        if (kind === "result")
          await other.deliver(
            open.ticket,
            {
              ticket: open.ticket,
              purchaseSignature: open.signature,
              buyer,
              signature: "result",
              at: 1,
              serial: 1,
              poolBefore: 2,
              blockValue: "fixture",
              slot: 3,
            },
            true,
          )
        if (kind === "changed") await other.open(newer)
        if (kind === "record") f.storage.setItem(other.key, "{")
        if (kind === "history")
          f.storage.setItem(other.key, JSON.stringify({ open, results: [], refunds: [null] }))
        if (kind === "lock") restore = f.holdUpdates()
        if (kind === "read" || kind === "write") {
          const denied = () => {
            throw new DOMException("Unavailable", "QuotaExceededError")
          }
          const unavailable =
            kind === "read"
              ? spyOn(f.storage, "getItem").mockImplementation(denied)
              : spyOn(f.storage, "setItem").mockImplementation(denied)
          restore = () => unavailable.mockRestore()
        }
      },
    })
    await flush()
    restore()
    expect(tab.view().notice?.about === "expired").toBe(kind === "open" || kind === "history")
    if (kind === "confirmed") expect(other.read().open?.confirmed).toBe(true)
    if (kind === "changed") {
      await advance(2_500)
      expect(tab.state().own?.signature).toBe(newer.signature)
    }
    if (kind === "result") expect(other.read().results).toHaveLength(1)
    if (kind === "refund") {
      expect(other.read().refunds).toHaveLength(1)
      await tab.refresh()
      await flush()
      await advance(2_500)
      expect(tab.refunds).toEqual([])
      expect(tab.view().notice?.about).toBe("resultUnavailable")
    }
    if (kind === "read" || kind === "write" || kind === "proof" || kind === "lock")
      expect(other.read().open).toEqual(open)
    if (kind === "record") expect(f.storage.getItem()).toBe("{")
    if (kind === "history") expect(JSON.parse(f.storage.getItem()!).refunds).toEqual([null])
    if (kind !== "open" && kind !== "refund" && kind !== "history") {
      await tab.press()
      expect(tab.calls).toEqual({ buy: 0, quote: 0, wallet: 0, send: 0 })
    }
  })

const reconciliationCases = [
  {
    row: { ticket: open.ticket, paid: open.paid, purchaseSignature: open.signature },
    when: "start",
    outcome: "confirmed",
  },
  { row: { ticket: open.ticket, paid: open.paid }, when: "start", outcome: "expired" },
  {
    row: { ticket: open.ticket, paid: open.paid, purchaseSignature: open.signature },
    when: "close",
    outcome: "confirmed",
  },
  {
    row: { ticket: open.ticket, paid: open.paid, purchaseSignature: open.signature },
    when: "closed",
    outcome: "confirmed",
  },
  {
    row: {
      ticket: open.ticket,
      paid: open.paid,
      purchaseSignature: bs58.encode(new Uint8Array(64).fill(21)),
    },
    when: "close",
    outcome: "expired",
  },
  {
    row: { ticket: keyOf(19), paid: open.paid, purchaseSignature: open.signature },
    when: "close",
    outcome: "confirmed",
  },
  {
    row: { ticket: open.ticket, paid: open.paid + 1, purchaseSignature: open.signature },
    when: "close",
    outcome: "confirmed",
  },
] as const

for (const [index, { row, when, outcome }] of reconciliationCases.entries())
  test(`purchase record reconciliation ${recordCases.length + index + 1}`, async () => {
    const f = fixture()
    const record = f.record()
    await record.open(open)
    const refund = { ...row, at: 1, signature: "payment" }
    function save() {
      f.storage.setItem(
        record.key,
        JSON.stringify({
          open: when === "closed" ? undefined : open,
          results: [],
          refunds: [refund],
        }),
      )
    }
    if (when === "start") save()
    let first = true
    const write = spyOn(f.storage, "setItem")
    const tab = visit(f, {
      poll: true,
      closeAtPool() {
        if (when === "start" || !first) return
        first = false
        save()
        write.mockClear()
      },
    })
    await flush()
    for (const ms of [2_500, 5_000, 10_000]) await advance(ms)
    tab.resume()
    await flush()
    expect(tab.refunds).toEqual([])
    expect(tab.view().notice?.about).toBe(outcome === "expired" ? "expired" : "resultUnavailable")
    expect(record.read().open?.confirmed).toBe(
      outcome === "confirmed" && when !== "closed" ? true : undefined,
    )
    expect(record.read().refunds).toEqual([refund])
    if (when === "closed") expect(write).not.toHaveBeenCalled()
    expect(tab.calls).toEqual({ buy: 0, quote: 0, wallet: 0, send: 0 })
  })

test("settles the same purchase across tabs", async () => {
  const f = fixture()
  await f.record().open(open)
  const proceed = Promise.withResolvers<void>()
  const second = visit(f, { closeAtPool: () => proceed.promise })
  await flush()
  const first = visit(f)
  await flush()
  expect(first.view().notice?.about).toBe("expired")
  proceed.resolve()
  await flush()
  expect(second.view().notice?.about).toBe("expired")
  expect(second.view().step).toBe("ready")
})

test.each(["refund", "result", "unreceived"] as const)(
  "continues reconciling a purchase after a temporary interruption",
  async (outcome) => {
    const f = fixture()
    const other = f.record()
    await other.open(open)
    spyOn(globalThis, "reportError").mockImplementation(() => {})
    const tab = visit(f, { poll: true })
    const refused = spyOn(f.storage, "setItem").mockImplementation(() => {
      throw new DOMException("Unavailable", "QuotaExceededError")
    })
    await flush()
    await advance(2_500)
    expect(tab.waits.slice(0, 2)).toEqual([2_500, 5_000])
    expect(tab.view().notice?.about).toBe("unread")
    await tab.press()
    expect(tab.calls).toEqual({ buy: 0, quote: 0, wallet: 0, send: 0 })
    refused.mockRestore()
    if (outcome === "refund") {
      await other.close(open.ticket, {
        refunded: {
          ticket: open.ticket,
          purchaseSignature: open.signature,
          at: 1,
          paid: open.paid,
        },
      })
      tab.resume()
    } else {
      if (outcome === "result")
        await other.deliver(
          open.ticket,
          {
            ticket: open.ticket,
            purchaseSignature: open.signature,
            buyer,
            signature: "result",
            at: 1,
            serial: 1,
            poolBefore: 2,
            blockValue: "fixture",
            slot: 3,
          },
          true,
        )
      await advance(5_000)
    }
    await flush()
    expect(tab.refunds).toEqual([])
    expect(tab.deliveries).toEqual(outcome === "result" ? [open.ticket] : [])
    expect(tab.view().notice?.about === "expired").toBe(outcome === "unreceived")
    await advance(60_000)
    await tab.refresh()
    await flush()
    expect(tab.refunds).toEqual([])
    if (outcome === "refund") expect(tab.view().notice?.about).toBe("resultUnavailable")
    expect(other.read().refunds).toHaveLength(outcome === "refund" ? 1 : 0)
    expect(other.read().results).toHaveLength(outcome === "result" ? 1 : 0)
  },
)
