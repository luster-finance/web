// Signs a draw quote inside workerd: the built Worker, the SDK's chain reads and the settlement Worker's RPC.
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { ed25519 } from "@noble/curves/ed25519"
import { expect } from "@playwright/test"
import { Ed25519Program, Keypair, PublicKey } from "@solana/web3.js"
import bs58 from "bs58"
import { createTestHarness } from "wrangler"

import {
  ecvrfQuoteSignature,
  encodeTimedRequestId,
  machineTicket,
  poolAddress,
} from "../src/contracts/idl/sdk/gacha.mts"
import { decodeQuote } from "../src/contracts/idl/sdk/payments.mts"
import { drawPrice } from "../src/gacha/draw-price"
import type { DrawQuoteReply } from "../src/gacha/draw-quote"
import { drawAccounts } from "../tests/draw-chain"
import type { ReserveInput } from "../worker/settler-api"
import { displayTest } from "./display-worker"
import { copyWorker } from "./fixtures/worker/files.ts"
import { test } from "./test"

const RPC_HOST = "chain.example"
const RPC_KEY = "rpc-url-key"
const SETTLER_HOST = "settler.example"
const requestId = "0123456789abcdef"
const signer = Keypair.generate()
const signerSecret = bs58.encode(signer.secretKey)
const newBuyer = () => Keypair.generate().publicKey.toBase58()

/** Forwards each RPC method to the test, which decides the answer. */
const settlerSource = `import { WorkerEntrypoint } from "cloudflare:workers"
async function ask(method, input) {
  const body = JSON.stringify({ method, input })
  const response = await fetch("https://${SETTLER_HOST}/", { method: "POST", body })
  if (!response.ok) throw new Error("The settler failed")
  return response.json()
}
export class SettlerEntrypoint extends WorkerEntrypoint {
  status(pool) { return ask("status", pool) }
  reserve(input) { return ask("reserve", input) }
}
export default { fetch: () => new Response(null, { status: 404 }) }
`

test("the built Worker signs a draw quote only with a reservation", async () => {
  const chain = await drawAccounts(signer.publicKey)
  const reservations: ReserveInput[] = []
  const outside: string[] = []
  let chainReads = 0
  let settle: (input: ReserveInput) => Promise<Response>
  const reserve = async ({ expiresAt }: ReserveInput) =>
    Response.json({ state: "reserved", expiresAt })

  const realFetch = globalThis.fetch
  // The Workers' outbound requests arrive at the global `fetch` of this process.
  globalThis.fetch = (async (...input: Parameters<typeof fetch>) => {
    const request = new Request(...input)
    const { hostname, pathname } = new URL(request.url)
    if (hostname === RPC_HOST && pathname === "/" + RPC_KEY) {
      chainReads++
      const { id, params } = (await request.json()) as { id: number; params: [string] }
      const value = chain.get(params[0]) ?? null
      return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value } })
    }
    if (hostname === SETTLER_HOST) {
      const { method, input: reservation } = (await request.json()) as {
        method: string
        input: ReserveInput
      }
      if (method === "status") return Response.json({ state: "open" })
      reservations.push(reservation)
      return settle(reservation)
    }
    outside.push(hostname)
    throw new TypeError("The test Worker cannot reach " + hostname)
  }) as typeof fetch

  const dir = await mkdtemp(join(tmpdir(), "luster-draw-quote-"))
  const config = await copyWorker(dir)
  Object.assign(config.vars, {
    QUOTE_BUYERS: "*",
    QUOTE_SIGNING_KEY: signerSecret,
    V3_RPC_URLS: `https://${RPC_HOST}/${RPC_KEY}`,
  })
  const settlerName = "luster-settler"
  config.services = [{ binding: "SETTLER", service: settlerName, entrypoint: "SettlerEntrypoint" }]
  config.ratelimits = [
    { name: "QUOTE_IP_LIMITER", namespace_id: "1", simple: { limit: 1000, period: 60 } },
    { name: "QUOTE_BUYER_LIMITER", namespace_id: "2", simple: { limit: 2, period: 60 } },
    { name: "QUOTE_TOTAL_LIMITER", namespace_id: "3", simple: { limit: 1000, period: 60 } },
  ]
  const configPath = join(dir, "test.json")
  await writeFile(configPath, JSON.stringify(config))
  await writeFile(join(dir, "settler.js"), settlerSource)
  const settlerConfig = join(dir, "settler.json")
  await writeFile(
    settlerConfig,
    JSON.stringify({
      name: settlerName,
      main: "settler.js",
      compatibility_date: config.compatibility_date,
    }),
  )

  const server = createTestHarness({ workers: [{ configPath }, { configPath: settlerConfig }] })
  const replies: string[] = []
  const quote = async (buyer: string, id = requestId) => {
    const response = await server.getWorker().fetch("/api/gacha/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ buyer, requestId: id }),
    })
    const text = await response.text()
    replies.push(text)
    return { status: response.status, body: JSON.parse(text) as DrawQuoteReply }
  }
  try {
    await server.listen()
    const status = await server.getWorker().fetch("/api/gacha/status")
    expect(await status.json()).toEqual({ state: "open" })

    settle = reserve
    // The deployed settings refuse the 16-byte ID of a page opened before the program update.
    expect(await quote(newBuyer(), requestId.repeat(2))).toEqual({
      status: 409,
      body: { state: "reload", reason: "LegacyRequestId" },
    })
    expect(reservations).toEqual([])
    expect(chainReads).toBe(0)
    const buyer = newBuyer()
    const { status: code, body } = await quote(buyer)
    expect(body.state, JSON.stringify(server.getLogs())).toBe("signed")
    expect(code).toBe(200)
    if (body.state !== "signed") return
    const bytes = Buffer.from(body.quote, "base64")
    const signature = Buffer.from(body.signature, "base64")
    const signed = decodeQuote(bytes)
    const nonce = encodeTimedRequestId(body.expiresAt, Buffer.from(requestId, "hex"))
    expect(signed.buyer.toBase58()).toBe(buyer)
    expect(signed.treasury.toBase58()).toBe(
      machineTicket(poolAddress, new PublicKey(buyer), nonce).toBase58(),
    )
    expect(Number(signed.amount)).toBe(drawPrice())
    expect(Number(signed.expiresAt)).toBe(body.expiresAt)
    expect(ed25519.verify(signature, bytes, signer.publicKey.toBytes())).toBe(true)
    const { data } = Ed25519Program.createInstructionWithPublicKey({
      publicKey: signer.publicKey.toBytes(),
      message: bytes,
      signature,
    })
    const inTransaction = ecvrfQuoteSignature(data, bytes, signer.publicKey.toBytes())
    expect(inTransaction.equals(signature)).toBe(true)
    expect(reservations).toEqual([
      {
        pool: poolAddress.toBase58(),
        requestId: expect.stringMatching(/^[0-9a-f]{32}$/),
        expiresAt: body.expiresAt,
      },
    ])
    console.log("Signed in workerd:", JSON.stringify({ ...body, chainReads }))

    const stopped = { state: "stopped", since: 1, reason: "funds" }
    const refusals = [
      ["stopped", async () => Response.json(stopped)],
      ["unavailable", async () => new Response(null, { status: 500 })],
      ["unavailable", (input: ReserveInput) => sleep(3_000).then(() => reserve(input))],
    ] as const
    for (const [state, answer] of refusals) {
      settle = answer
      expect(await quote(newBuyer())).toEqual({ status: 503, body: { state } })
    }
    expect(reservations).toHaveLength(1 + refusals.length)

    // The limiter's window can turn over between two requests, so ask until it refuses.
    settle = reserve
    const eager = newBuyer()
    let last, before
    for (let i = 0; i < 6 && last?.status !== 429; i++) {
      before = { reservations: reservations.length, chainReads }
      last = await quote(eager)
    }
    expect(last).toEqual({ status: 429, body: { state: "limited" } })
    expect({ reservations: reservations.length, chainReads }).toEqual(before)

    const logs = JSON.stringify(server.getLogs())
    for (const word of ["draw-stopped", "draw-unavailable", "draw-limited"])
      expect(logs).toContain(word)
    const visible = logs + replies.join()
    for (const secret of [signerSecret, RPC_HOST, RPC_KEY, buyer, eager])
      expect(visible).not.toContain(secret)
    expect(replies.join()).not.toContain("funds")
    expect(outside).toEqual([])
  } finally {
    await server.close()
    globalThis.fetch = realFetch
    await rm(dir, { recursive: true, force: true })
  }
})

for (const [lang, fee] of [
  ["en", "+ Network costs (account rent is returned later)"],
  ["ja", "+ ネットワーク費用(保管料は後で戻ります)"],
])
  displayTest(
    `the deployed settings say that account rent is returned later (${lang})`,
    async ({ page, displayURL }) => {
      await page.goto(`${displayURL}/?lang=${lang}`)
      await expect(page.locator("html")).toHaveAttribute("data-rent-returns", "1")
      await expect(page.locator(".network-cost dt")).toHaveText(fee)
    },
  )
