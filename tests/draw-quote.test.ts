import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"

import { BN, Program } from "@anchor-lang/core"
import { ed25519 } from "@noble/curves/ed25519"
import { Connection, Ed25519Program, Keypair, PublicKey } from "@solana/web3.js"
import bs58 from "bs58"

import {
  ecvrfConfigAddress,
  ecvrfQuoteSignature,
  gachaProgram,
  machineTicket,
  poolAddress,
} from "../src/contracts/idl/sdk/gacha.mts"
import gachaIdl from "../src/contracts/idl/sdk/idl/gacha.json"
import paymentsIdl from "../src/contracts/idl/sdk/idl/payments.json"
import {
  decodeQuote,
  nativeMint,
  paidConfigAddress,
  programId as paymentsProgram,
} from "../src/contracts/idl/sdk/payments.mts"
import source from "../src/contracts/idl/sdk/source.json"
import setting from "../src/gacha/draw-price.json" with { type: "json" }
import { drawPrice } from "../src/gacha/draw-price.ts"
import { type DrawQuoteReply, readIntake, requestDrawQuote } from "../src/gacha/draw-quote.ts"
import type { GachaEnv } from "../worker/env"
import { handleApi } from "../worker/index.ts"
import type { ReserveInput, SettlerApi } from "../worker/settler-api.ts"

const NOW = 1_800_000_000
const RPC_HOST = "rpc-host.example"
const RPC_KEY = "rpc-url-key"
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
/** An answer the types do not allow, as a mismatched Worker would send it. */
const malformed = (value: unknown) => async () => value as never

const configured = (change: Partial<GachaEnv> = {}): GachaEnv => ({
  QUOTE_BUYERS: buyer,
  QUOTE_SIGNING_KEY: signerSecret,
  V3_RPC_URLS: `https://${RPC_HOST}/${RPC_KEY}`,
  SETTLER: settler(),
  ...change,
})

const offline = { connection: new Connection("http://127.0.0.1:1") }
const gacha = new Program(gachaIdl, offline).coder.accounts
const payments = new Program(paymentsIdl, offline).coder.accounts
async function accounts(quoteSigner: PublicKey) {
  const key = Keypair.generate().publicKey
  const account = async (owner: PublicKey, data: Promise<Buffer>) => ({
    owner: owner.toBase58(),
    data: [(await data).toString("base64"), "base64"],
    executable: false,
    lamports: 1,
    rentEpoch: 0,
    space: 0,
  })
  return new Map([
    [
      paidConfigAddress.toBase58(),
      await account(
        paymentsProgram,
        payments.encode("paidConfig", { admin: key, quoteSigner, treasury: key }),
      ),
    ],
    [
      ecvrfConfigAddress(poolAddress).toBase58(),
      await account(
        gachaProgram,
        gacha.encode("ecvrfConfig", {
          deployment: Array(32).fill(1),
          publicKey: Array(32).fill(2),
        }),
      ),
    ],
    [
      poolAddress.toBase58(),
      await account(
        gachaProgram,
        gacha.encode("pool", {
          admin: key,
          seeded: 100,
          settled: 0,
          root: Array(32).fill(3),
          available: new BN(7),
          queue: [],
        }),
      ),
    ],
  ])
}

let chain: Awaited<ReturnType<typeof accounts>>
let rpcCalls: number
let env: GachaEnv
let replies: string[]
let clock: number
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
  if (new URL(url).host !== RPC_HOST) throw new Error(`Unexpected request to ${url}`)
  const { id, params } = JSON.parse(init!.body as string)
  const value = chain.get(params[0]) ?? null
  return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value } })
}

beforeEach(async () => {
  mock.restore()
  setting.lamports = 120_000
  chain = await accounts(signer.publicKey)
  rpcCalls = 0
  reservations = []
  replies = []
  clock = NOW * 1000 + 999
  env = configured()
  spies = spyOnWorld()
})
const logged = () => JSON.stringify(spies.logs.flatMap((log) => log.mock.calls))
afterEach(() => {
  const visible = replies.join() + logged()
  for (const secret of [signerSecret, RPC_HOST, RPC_KEY, buyer, other])
    expect(visible).not.toContain(secret)
})
afterAll(() => {
  setting.lamports = 120_000
  mock.restore()
})

async function post(body: unknown) {
  const response = await route("/api/gacha/quote", { method: "POST", body: JSON.stringify(body) })
  return { status: response.status, body: (await response.json()) as DrawQuoteReply }
}
const buy = (price = drawPrice()!) => requestDrawQuote({ buyer, requestId, price })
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
  })

  test("reserves the same pool, request and expiry that it signs", async () => {
    const { quote } = await buy()
    const { expiresAt } = decodeQuote(quote)
    expect(reservations).toEqual([
      { pool: poolAddress.toBase58(), requestId, expiresAt: Number(expiresAt) },
    ])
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

  test("goes to every buyer only when the setting says so", async () => {
    env.QUOTE_BUYERS = "*"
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
      refusal(readIntake()),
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
      chain = await accounts(Keypair.generate().publicKey)
      await refused("unavailable")
      chain.delete(paidConfigAddress.toBase58())
      await refused("unavailable")
    })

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

describe("draw status", () => {
  const status = async () => {
    const response = await route("/api/gacha/status")
    return { status: response.status, body: await response.json() }
  }
  afterEach(() => {
    expect(reservations).toEqual([])
    expect(spies.sign).toHaveBeenCalledTimes(0)
  })

  test("is open for everyone, whoever may buy", async () => {
    env = { SETTLER: settler() }
    expect(await status()).toEqual({ status: 200, body: { state: "open" } })
    expect(await readIntake()).toBe("open")
  })

  test("is stopped without the reason, which only the log has", async () => {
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
    env.SETTLER = SETTLER
    expect(await status()).toEqual({ status: 200, body: { state: "unavailable" } })
    expect(await refusal(readIntake())).toContain("unavailable")
  })
})

test("the draw SDK is the unmodified copy of the recorded commit", async () => {
  for (const [file, blob] of Object.entries(source.blobs)) {
    const url = new URL(`../src/contracts/idl/sdk/${file}`, import.meta.url)
    const content = Buffer.from(await Bun.file(url).arrayBuffer())
    const hash = createHash("sha1").update(`blob ${content.length}\0`).update(content)
    expect(hash.digest("hex")).toBe(blob)
  }
})
