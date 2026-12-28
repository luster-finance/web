import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"

import { ed25519 } from "@noble/curves/ed25519"
import { Ed25519Program, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js"
import bs58 from "bs58"

import { missingNames, readConfig } from "../scripts/check-worker-names.ts"
import {
  ecvrfConfigAddress,
  ecvrfQuoteSignature,
  encodeTimedRequestId,
  gachaProgram,
  machineTicket,
  poolAddress,
} from "../src/contracts/idl/sdk/gacha.mts"
import { decodeQuote, nativeMint, paidConfigAddress } from "../src/contracts/idl/sdk/payments.mts"
import source from "../src/contracts/idl/sdk/source.json"
import setting from "../src/gacha/draw-price.json" with { type: "json" }
import { drawPrice } from "../src/gacha/draw-price.ts"
import { type DrawQuoteReply, readIntake, requestDrawQuote } from "../src/gacha/draw-quote.ts"
import { showRentReturn, type GachaEnv } from "../worker/env"
import { handleApi } from "../worker/index.ts"
import type { ReserveInput, SettlerApi } from "../worker/settler-api.ts"
import { drawAccounts } from "./draw-chain.ts"

const NOW = 1_800_000_000
const RPC_HOST = "rpc-host.example"
const RPC_URL = `https://${RPC_HOST}/`
const SILENT_HOST = "silent-host.example"
const signer = Keypair.generate()
const buyer = Keypair.generate().publicKey.toBase58()
const other = Keypair.generate().publicKey.toBase58()
const requestId = "0123456789abcdef0123456789abcdef"
const signerSecret = bs58.encode(signer.secretKey)

type Reservation = Awaited<ReturnType<SettlerApi["reserve"]>>
const stopped = { state: "stopped", since: NOW - 5, reason: "funds" } as const
const reserved = async ({ expiresAt }: ReserveInput): Promise<Reservation> => ({
  state: "reserved",
  expiresAt,
})
const never = () => new Promise<never>(() => {})
const fails = async () => {
  throw new Error(`settler failed for ${buyer}`)
}

let reservations: ReserveInput[]
function settler({
  status = async () => ({ state: "open" }),
  reserve = reserved,
}: Partial<SettlerApi> = {}): SettlerApi {
  return {
    status,
    reserve(input) {
      reservations.push(input)
      return reserve(input)
    },
  }
}
/** Counts like the binding: a refused call adds nothing. */
function limiter(limit = 10) {
  const counts = new Map<string, number>()
  return {
    counts,
    async limit({ key }: { key: string }) {
      const count = counts.get(key) ?? 0
      if (count < limit) counts.set(key, count + 1)
      return { success: count < limit }
    },
  }
}
const limiters = ({ ip = 10, perBuyer = 10, total = 30 } = {}) => ({
  QUOTE_IP_LIMITER: limiter(ip),
  QUOTE_BUYER_LIMITER: limiter(perBuyer),
  QUOTE_TOTAL_LIMITER: limiter(total),
})

/** An answer the types do not allow, as a mismatched Worker would send it. */
const malformed = (value: unknown) => async () => value as never

const configured = (change: Partial<GachaEnv> = {}): GachaEnv => ({
  QUOTE_BUYERS: buyer,
  QUOTE_SIGNING_KEY: signerSecret,
  V3_RPC_URLS: RPC_URL,
  SETTLER: settler(),
  ...change,
})

let chain: Awaited<ReturnType<typeof drawAccounts>>
let rpcCalls: number
let rpcReads: { method: string; account: string }[]
let env: GachaEnv
let replies: string[]
let clock: number
let chainTime: number
const spyOnWorld = () => ({
  sign: spyOn(ed25519, "sign"),
  fetch: spyOn(globalThis, "fetch").mockImplementation(route as typeof fetch),
  now: spyOn(Date, "now").mockImplementation(() => clock),
  logs: (["log", "info", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation(() => {}),
  ),
})
let spies: ReturnType<typeof spyOnWorld>

/** Serves the browser's calls from the real API handler, and the Worker's calls from the test chain. */
async function route(input: unknown, init?: RequestInit) {
  const url = String(input)
  if (url.startsWith("/api/")) {
    const response = await handleApi(new Request("http://site.test" + url, init), env)
    replies.push(await response.clone().text())
    return response
  }
  rpcCalls++
  if (new URL(url).host !== RPC_HOST) throw new Error("Unexpected RPC request")
  const { id, method, params } = JSON.parse(init!.body as string)
  rpcReads.push({ method, account: params[0] })
  let value = chain.get(params[0]) ?? null
  if (value && params[0] === SYSVAR_CLOCK_PUBKEY.toBase58()) {
    const bytes = Buffer.from(value.data[0]!, "base64")
    bytes.writeBigInt64LE(BigInt(chainTime), 32)
    value = { ...value, data: [bytes.toString("base64"), "base64"] }
  }
  return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value } })
}

beforeEach(async () => {
  mock.restore()
  setting.lamports = 120_000
  chain = await drawAccounts(signer.publicKey)
  rpcCalls = 0
  rpcReads = []
  reservations = []
  replies = []
  clock = NOW * 1000 + 999
  chainTime = NOW
  env = configured()
  spies = spyOnWorld()
})
const logged = () => JSON.stringify(spies.logs.flatMap((log) => log.mock.calls))
afterEach(() => {
  const visible = replies.join() + logged()
  for (const secret of [signerSecret, RPC_HOST, SILENT_HOST, buyer, other, clientIp])
    expect(visible.includes(secret)).toBe(false)
})
afterAll(() => {
  setting.lamports = 120_000
  mock.restore()
})

const clientIp = "203.0.113.7"
async function post(body: unknown, ip = clientIp) {
  const response = await route("/api/gacha/quote", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "cf-connecting-ip": ip },
  })
  return { status: response.status, body: (await response.json()) as DrawQuoteReply }
}
/** These RPC hosts take a request and never answer. */
const silence = (...hosts: string[]) =>
  spies.fetch.mockImplementation((async (url: string, init?: RequestInit) =>
    url.startsWith("/") || !hosts.includes(new URL(url).host)
      ? route(url, init)
      : new Promise((_, reject) =>
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)),
        )) as typeof fetch)
const buy = (price = drawPrice()!) => requestDrawQuote({ buyer, requestId, price })

test.each(["single", "first", "next"] as const)(
  "handles the %s RPC setting in a quote",
  async (position) => {
    const marker = crypto.randomUUID()
    const ignored = `${RPC_URL}?value=${marker}`
    env.V3_RPC_URLS = {
      single: ignored,
      first: `${ignored},${RPC_URL}`,
      next: `https://unavailable.invalid/,${ignored}`,
    }[position]

    const { body, status } = await post({ buyer, requestId })
    const attempts = spies.fetch.mock.calls.map(([url]) =>
      url instanceof Request ? url.url : url.toString(),
    )
    expect({
      attempts: attempts.filter((url) => url.includes(marker)).length,
      visible: (logged() + JSON.stringify(body)).includes(marker),
    }).toEqual({ attempts: 0, visible: false })
    expect(attempts.includes(RPC_URL)).toBe(position === "first")
    expect(reservations.length).toBe(position === "first" ? 1 : 0)
    expect(status).toBe(position === "first" ? 200 : 503)
    expect(body.state).toBe(position === "first" ? "signed" : "unavailable")
  },
)
const refusal = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: Error) => error.message,
  )

describe("an issued quote", () => {
  test("is a draw the contract accepts: fixed price, this buyer's ticket, 90 seconds", async () => {
    env.SETTLER = settler({
      reserve: async (input) => {
        clock += 1000
        return reserved(input)
      },
    })
    const quote = await buy()
    const signed = decodeQuote(quote.quote)
    expect(signed.program.equals(gachaProgram)).toBe(true)
    expect(signed.buyer.toBase58()).toBe(buyer)
    expect(signed.mint.equals(nativeMint)).toBe(true)
    expect(signed.amount).toBe(120_000n)
    const nonce = Buffer.from(requestId, "hex")
    expect(signed.treasury).toEqual(machineTicket(poolAddress, new PublicKey(buyer), nonce))
    expect(signed.expiresAt).toBe(BigInt(NOW + 90))
    expect(quote).toMatchObject({ serverTime: NOW + 1, expiresAt: NOW + 90 })

    expect(quote.quoteSigner.equals(signer.publicKey)).toBe(true)
    expect(ed25519.verify(quote.signature, quote.quote, signer.publicKey.toBytes())).toBe(true)
    const { data } = Ed25519Program.createInstructionWithPublicKey({
      publicKey: quote.quoteSigner.toBytes(),
      message: quote.quote,
      signature: quote.signature,
    })
    const inTransaction = ecvrfQuoteSignature(
      data,
      Buffer.from(quote.quote),
      signer.publicKey.toBytes(),
    )
    expect(inTransaction.equals(quote.signature)).toBe(true)
    expect(spies.sign).toHaveBeenCalledTimes(1)
    expect(rpcReads.map(({ method }) => method)).toEqual(Array(5).fill("getAccountInfo"))
    expect(
      rpcReads.filter(({ account }) => account === SYSVAR_CLOCK_PUBKEY.toBase58()),
    ).toHaveLength(1)
  })

  test("an 8-byte request signs for the ticket whose ID starts with the signed expiry", async () => {
    const random = Buffer.from(requestId.slice(0, 16), "hex")
    const quote = await requestDrawQuote({
      buyer,
      requestId: random.toString("hex"),
      price: 120_000,
    })
    const signed = decodeQuote(quote.quote)
    const timed = encodeTimedRequestId(signed.expiresAt, random)
    expect(signed.treasury).toEqual(machineTicket(poolAddress, new PublicKey(buyer), timed))
  })

  test("the updated program phase requires the 8-byte request format", async () => {
    Object.assign(env, { QUOTE_REQUEST_ID: "timed-only" })
    expect(await post({ buyer, requestId })).toEqual({
      status: 409,
      body: { state: "reload", reason: "LegacyRequestId" },
    })
    expect(reservations).toHaveLength(0)
    expect(await post({ buyer, requestId: requestId.slice(0, 16) })).toMatchObject({
      status: 200,
      body: { state: "signed" },
    })
  })

  test.each([8, 16])("the compatible phase issues a quote for %i request bytes", async (bytes) => {
    env.QUOTE_REQUEST_ID = "compatible"
    expect(await post({ buyer, requestId: requestId.slice(0, 2 * bytes) })).toMatchObject({
      status: 200,
      body: { state: "signed" },
    })
  })

  test("an invalid request ID setting never signs or reserves either format", async () => {
    env.QUOTE_REQUEST_ID = "bad-value"
    for (const id of [requestId, requestId.slice(0, 16)])
      expect(await post({ buyer, requestId: id })).toEqual({
        status: 503,
        body: { state: "unavailable" },
      })
    expect(rpcCalls).toBe(0)
    expect(reservations).toHaveLength(0)
    expect(spies.sign).not.toHaveBeenCalled()
  })

  test("signs only through chain time plus 3,600 seconds", async () => {
    chainTime = NOW + 90 - 3_601
    expect(await post({ buyer, requestId })).toEqual({
      status: 503,
      body: { state: "stopped", reason: "QuoteTtlTooLong" },
    })
    expect(reservations).toHaveLength(0)
    expect(spies.sign).toHaveBeenCalledTimes(0)
    chainTime++
    expect((await post({ buyer, requestId })).body.state).toBe("signed")
  })

  test("reserves the same pool and expiry that it signs", async () => {
    const { expiresAt } = decodeQuote((await buy()).quote)
    expect(reservations).toEqual([
      {
        pool: poolAddress.toBase58(),
        requestId: expect.stringMatching(/^[0-9a-f]{32}$/),
        expiresAt: Number(expiresAt),
      },
    ])
  })

  test("takes one reservation per ticket: a retry keeps it, another buyer gets a new one", async () => {
    env.QUOTE_BUYERS = `${buyer},${other}`
    const reservationOf = async (body: { buyer: string; requestId: string }) => {
      expect((await post(body)).status).toBe(200)
      return reservations.at(-1)!.requestId
    }
    const first = await reservationOf({ buyer, requestId })
    expect(await reservationOf({ buyer, requestId })).toBe(first)
    expect(await reservationOf({ buyer: other, requestId })).not.toBe(first)
    expect(await reservationOf({ buyer, requestId: "f".repeat(32) })).not.toBe(first)
  })

  test("charges the price the page shows, and both follow the one setting", async () => {
    for (const lamports of [120_000, 345_678]) {
      setting.lamports = lamports
      expect(drawPrice()).toBe(lamports)
      const { status, body } = await post({ buyer, requestId })
      expect(status).toBe(200)
      if (body.state !== "signed") throw new Error("Expected a signed quote")
      expect(body.amount).toBe(String(lamports))
      expect(decodeQuote(Buffer.from(body.quote, "base64")).amount).toBe(BigInt(lamports))
      expect(decodeQuote((await buy()).quote).amount).toBe(BigInt(lamports))
    }
  })

  test("ignores an amount or a pool in the request", async () => {
    const { body } = await post({ buyer, requestId, amount: "1", pool: other, lamports: 1 })
    expect(body).toMatchObject({ state: "signed", amount: "120000" })
    expect(reservations[0].pool).toBe(poolAddress.toBase58())
  })

  test("is refused in the browser when it charges another price or lasts too long", async () => {
    expect(await refusal(buy(120_001))).toContain("price")
    const { body } = await post({ buyer, requestId })
    for (const change of [{ serverTime: NOW - 31 }, { serverTime: NOW + 90 }]) {
      spies.fetch.mockResolvedValueOnce(Response.json({ ...body, ...change }))
      expect(await refusal(buy())).toContain("expiry")
    }
  })

  test("is read from the next RPC when the first one is silent", async () => {
    env.V3_RPC_URLS = `https://${SILENT_HOST},${RPC_URL}`
    silence(SILENT_HOST)
    const started = performance.now()
    expect((await post({ buyer, requestId })).body.state).toBe("signed")
    expect(performance.now() - started).toBeWithin(1_900, 5_000)
    expect(reservations).toHaveLength(1)
  }, 10_000)

  test("goes to every buyer only when the setting says so", async () => {
    env = configured({ QUOTE_BUYERS: "*", ...limiters() })
    expect((await post({ buyer: other, requestId })).body.state).toBe("signed")
    env.QUOTE_BUYERS = `${other}, ${buyer}`
    expect((await post({ buyer, requestId })).body.state).toBe("signed")
  })
})

describe("no quote is signed", () => {
  afterEach(() => expect(spies.sign).toHaveBeenCalledTimes(0))

  const refused = async (state: "stopped" | "unavailable") => {
    expect(await post({ buyer, requestId })).toEqual({ status: 503, body: { state } })
    expect(await refusal(buy(120_000))).toContain("No draw quote")
  }

  test("while the settlement Worker has stopped, and only the log says why", async () => {
    env.SETTLER = settler({ reserve: async () => stopped })
    await refused("stopped")
    expect(replies.join()).not.toContain("funds")
    expect(logged()).toContain("funds")
  })

  test.each([
    ["it is unavailable", async () => ({ state: "unavailable" }) as const],
    ["it throws", fails],
    [
      "the reservation ends before the quote",
      malformed({ state: "reserved", expiresAt: NOW + 89 }),
    ],
    ["the reservation has no expiry", malformed({ state: "reserved" })],
    ["the expiry is text", malformed({ state: "reserved", expiresAt: "9999999999" })],
    ["it answers status instead", malformed({ state: "open" })],
    ["a stop has an unknown reason", malformed({ ...stopped, reason: "other" })],
    ["a stop has no time", malformed({ state: "stopped", reason: "late" })],
    ["it answers another state", malformed({ state: "open", expiresAt: NOW + 90 })],
    ["it answers nothing", malformed(undefined)],
    ["it answers text", malformed("reserved")],
  ])("when %s", async (_name, reserve) => {
    env.SETTLER = settler({ reserve })
    await refused("unavailable")
    expect(reservations.length).toBeGreaterThan(0)
  })

  test("when the settlement Worker takes longer than 2 seconds", async () => {
    env.SETTLER = settler({ reserve: never, status: never })
    const started = performance.now()
    const [{ body }, status] = await Promise.all([
      post({ buyer, requestId }),
      refusal(readIntake(undefined, buyer)),
    ])
    expect(body).toEqual({ state: "unavailable" })
    expect(status).toContain("unavailable")
    expect(performance.now() - started).toBeWithin(1_900, 4_000)
  })

  describe("or reserved", () => {
    afterEach(() => expect(reservations).toEqual([]))

    test("without the binding", async () => {
      delete env.SETTLER
      await refused("unavailable")
    })

    test("when the chain trusts another signer, or has no config", async () => {
      chain = await drawAccounts(Keypair.generate().publicKey)
      await refused("unavailable")
      chain.delete(paidConfigAddress.toBase58())
      await refused("unavailable")
    })

    test("when the chain takes longer than 5 seconds", async () => {
      spies.fetch.mockImplementation((async (url: string, init?: RequestInit) =>
        url.startsWith("/") ? route(url, init) : never()) as typeof fetch)
      const started = performance.now()
      expect((await post({ buyer, requestId })).body).toEqual({ state: "unavailable" })
      expect(performance.now() - started).toBeWithin(4_900, 7_000)
    }, 10_000)

    test("when no RPC answers", async () => {
      env.V3_RPC_URLS = `https://${SILENT_HOST},${RPC_URL}`
      silence(SILENT_HOST, RPC_HOST)
      const started = performance.now()
      expect((await post({ buyer, requestId })).body).toEqual({ state: "unavailable" })
      expect(performance.now() - started).toBeWithin(3_900, 5_500)
    }, 10_000)

    test("when the chain cannot be read", async () => {
      chain.delete(ecvrfConfigAddress(poolAddress).toBase58())
      await refused("unavailable")
      spies.fetch.mockImplementation((async (url: string, init?: RequestInit) => {
        if (url.startsWith("/")) return route(url, init)
        throw new Error(`Cannot connect to ${url}`)
      }) as typeof fetch)
      await refused("unavailable")
    })

    describe("before the chain is read", () => {
      afterEach(() => expect(rpcCalls).toBe(0))

      test.each([undefined, null, 0, -1, 1.5, "120000", Number.NaN, 2 ** 53])(
        "when the price setting is %p",
        async (lamports) => {
          setting.lamports = lamports as number
          expect(drawPrice()).toBeNull()
          await refused("unavailable")
        },
      )

      test.each([undefined, "", " ", other, `${buyer},`, `${buyer},x`, `*,${buyer}`, "**"])(
        "when the allowed buyers are %p",
        async (buyers) => {
          env.QUOTE_BUYERS = buyers
          await refused("unavailable")
        },
      )

      test.each([undefined, "", "not a key", bs58.encode(new Uint8Array(64).fill(1))])(
        "with a missing or broken signing key (%#)",
        async (key) => {
          env.QUOTE_SIGNING_KEY = key
          await refused("unavailable")
        },
      )

      test.each([
        ["the network", limiters({ ip: 0 })],
        ["the buyer", limiters({ perBuyer: 0 })],
        ["the total", limiters({ total: 0 })],
      ])("when %s is over the request limit", async (_name, limits) => {
        for (const QUOTE_BUYERS of ["*", buyer]) {
          env = configured({ QUOTE_BUYERS, ...limits })
          expect(await post({ buyer, requestId })).toEqual({
            status: 429,
            body: { state: "limited" },
          })
        }
      })

      test.each(["QUOTE_IP_LIMITER", "QUOTE_BUYER_LIMITER", "QUOTE_TOTAL_LIMITER"] as const)(
        "for everyone without %s",
        async (missing) => {
          env = configured({ QUOTE_BUYERS: "*", ...limiters() })
          delete env[missing]
          await refused("unavailable")
        },
      )

      test("when the limiter fails", async () => {
        env = configured({ QUOTE_BUYERS: "*", ...limiters(), QUOTE_IP_LIMITER: { limit: fails } })
        await refused("unavailable")
      })

      test("without RPC URLs", async () => {
        delete env.V3_RPC_URLS
        await refused("unavailable")
      })

      test.each([undefined, null, 1, "", "abc", bs58.encode(new Uint8Array(31).fill(9))])(
        "for the invalid buyer %p",
        async (invalid) => {
          env.QUOTE_BUYERS = "*"
          const { status, body } = await post({ buyer: invalid, requestId })
          expect(status).toBe(400)
          expect(body).toMatchObject({ code: "bad_request" })
        },
      )

      test.each([undefined, 1, "", requestId.slice(1), requestId + "0", requestId.toUpperCase()])(
        "for the invalid request ID %p",
        async (invalid) => {
          expect((await post({ buyer, requestId: invalid })).status).toBe(400)
        },
      )

      test("for a body that is not an object", async () => {
        const text = { method: "POST", body: "{" }
        expect((await route("/api/gacha/quote", text)).status).toBe(400)
        expect((await post(null)).status).toBe(400)
      })
    })
  })
})

describe("the request limit", () => {
  const newBuyer = () => Keypair.generate().publicKey.toBase58()
  const states = async (calls: { buyer: string; ip: string }[]) => {
    const seen = []
    for (const { buyer, ip } of calls) seen.push((await post({ buyer, requestId }, ip)).body.state)
    return seen
  }

  test("counts one network across buyers, and one buyer across networks", async () => {
    env = configured({ QUOTE_BUYERS: "*", ...limiters({ ip: 2 }) })
    const sameNetwork = ["2001:db8::1", "2001:db8:0:0:9:9:9:9", "2001:db8::ffff:2"]
    expect(await states(sameNetwork.map((ip) => ({ buyer: newBuyer(), ip })))).toEqual([
      "signed",
      "signed",
      "limited",
    ])
    expect(await states([{ buyer: newBuyer(), ip: "2001:db8:0:1::1" }])).toEqual(["signed"])

    env = configured({ QUOTE_BUYERS: "*", ...limiters({ perBuyer: 2 }) })
    expect(await states(["a", "b", "c"].map((ip) => ({ buyer, ip })))).toEqual([
      "signed",
      "signed",
      "limited",
    ])
  })

  test("counts every buyer and network together", async () => {
    env = configured({ QUOTE_BUYERS: "*", ...limiters({ total: 2 }) })
    expect(await states(["a", "b", "c"].map((ip) => ({ buyer: newBuyer(), ip })))).toEqual([
      "signed",
      "signed",
      "limited",
    ])
  })

  test("does not count a refused request toward the later limits", async () => {
    const byNetwork = limiters({ ip: 1 })
    env = configured({ QUOTE_BUYERS: "*", ...byNetwork })
    await states([1, 2, 3].map(() => ({ buyer, ip: "a" })))
    expect([...byNetwork.QUOTE_BUYER_LIMITER.counts.values()]).toEqual([1])
    expect([...byNetwork.QUOTE_TOTAL_LIMITER.counts.values()]).toEqual([1])

    const byBuyer = limiters({ perBuyer: 1 })
    env = configured({ QUOTE_BUYERS: "*", ...byBuyer })
    await states(["a", "b", "c"].map((ip) => ({ buyer, ip })))
    expect([...byBuyer.QUOTE_TOTAL_LIMITER.counts.values()]).toEqual([1])
  })
})

describe("draw status", () => {
  const status = async () => {
    const response = await route("/api/gacha/status")
    return { status: response.status, body: await response.json() }
  }
  afterEach(() => {
    expect(reservations).toEqual([])
    expect(spies.sign).toHaveBeenCalledTimes(0)
  })

  test("pauses for the public while a listed wallet can still quote", async () => {
    expect(await status()).toEqual({ status: 200, body: { state: "stopped" } })
    expect(await readIntake()).toBe("paused")
    const listed = await route("/api/gacha/status", { headers: { "x-draw-buyer": buyer } })
    expect(await listed.json()).toEqual({ state: "open" })
    const unlisted = await route("/api/gacha/status", { headers: { "x-draw-buyer": other } })
    expect(await unlisted.json()).toEqual({ state: "stopped" })
    expect((await post({ buyer, requestId })).body.state).toBe("signed")
    expect((await post({ buyer: other, requestId })).body.state).toBe("unavailable")
    reservations.length = 0
    spies.sign.mockClear()
  })

  test.each([undefined, "invalid-list"])(
    "reports the settlement Worker in the stop build with QUOTE_BUYERS %s",
    async (setting) => {
      env.QUOTE_BUYERS = setting
      expect(await status()).toEqual({ status: 200, body: { state: "open" } })
      env.SETTLER = settler({ status: async () => stopped })
      expect(await status()).toEqual({ status: 200, body: { state: "stopped" } })
    },
  )

  test("is open for everyone at public reopening", async () => {
    env.QUOTE_BUYERS = "*"
    expect(await status()).toEqual({ status: 200, body: { state: "open" } })
    expect(await readIntake()).toBe("open")
  })

  test("is stopped without the reason, which only the log has", async () => {
    env.QUOTE_BUYERS = "*"
    env.SETTLER = settler({ status: async () => stopped })
    expect(await status()).toEqual({ status: 200, body: { state: "stopped" } })
    expect(await readIntake()).toBe("paused")
    expect(logged()).toContain("funds")
  })

  test.each([
    ["unavailable", settler({ status: async () => ({ state: "unavailable" }) })],
    ["failing", settler({ status: fails })],
    ["malformed", settler({ status: malformed({ state: "reserved", expiresAt: NOW }) })],
    ["not bound", undefined],
  ])("is unavailable when the settlement Worker is %s", async (_name, SETTLER) => {
    env.QUOTE_BUYERS = "*"
    env.SETTLER = SETTLER
    expect(await status()).toEqual({ status: 200, body: { state: "unavailable" } })
    expect(await refusal(readIntake())).toContain("unavailable")
  })
})

test("rent return copy stays enabled through an emergency stop", () => {
  expect(showRentReturn({ QUOTE_BUYERS: "*" })).toBe(false)
  expect(showRentReturn({ QUOTE_BUYERS: buyer })).toBe(false)
  expect(showRentReturn({ DRAW_RENT_RETURN: "0" })).toBe(false)
  expect(showRentReturn({ DRAW_RENT_RETURN: "1" })).toBe(true)
  expect(showRentReturn({ QUOTE_BUYERS: "*", DRAW_RENT_RETURN: "1" })).toBe(true)
})

const deployed = readConfig(new URL("../wrangler.jsonc", import.meta.url))

test("a deploy gives the Worker every name it reads, once its secrets exist", () => {
  const secrets = ["QUOTE_SIGNING_KEY", "V3_RPC_URLS"]
  expect(missingNames(deployed, secrets)).toEqual([])
  expect(missingNames(deployed, secrets.slice(1))).toEqual(["QUOTE_SIGNING_KEY"])
  expect(missingNames({ ...deployed, vars: {} }, secrets)).toEqual(
    expect.arrayContaining(["QUOTE_BUYERS", "GA4_MEASUREMENT_ID", "GA4_FRAME_ORIGIN"]),
  )
})

test("the deployed setting lets every buyer in, and counts them", async () => {
  const setting = String(deployed.vars?.QUOTE_BUYERS)
  env = configured({ QUOTE_BUYERS: setting, ...limiters({ total: 2 }) })
  expect((await post({ buyer, requestId })).body.state).toBe("signed")
  expect((await post({ buyer: other, requestId })).body.state).toBe("signed")
  expect((await post({ buyer, requestId })).body.state).toBe("limited")
  env = configured({ QUOTE_BUYERS: setting })
  expect((await post({ buyer, requestId })).body.state).toBe("unavailable")
})

test("the draw SDK is the unmodified copy of the recorded commit", async () => {
  for (const [file, blob] of Object.entries(source.blobs)) {
    const url = new URL(`../src/contracts/idl/sdk/${file}`, import.meta.url)
    const content = Buffer.from(await Bun.file(url).arrayBuffer())
    const hash = createHash("sha1").update(`blob ${content.length}\0`).update(content)
    expect(hash.digest("hex")).toBe(blob)
  }
})
