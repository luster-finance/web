import { describe, expect, test } from "bun:test"

import { ed25519 } from "@noble/curves/ed25519"
import { Ed25519Program, Keypair } from "@solana/web3.js"
import bs58 from "bs58"

import {
  amountFor,
  assessLiquidity,
  decodeQuote,
  encodeQuote,
  formatUnits,
  QUOTE_LENGTH,
  realPools,
  SOL_MINT,
} from "../src/pay/quote.ts"
import { tokens } from "../src/pay/tokens.ts"
import {
  priceCache,
  type PriceFetch,
  coingeckoClient,
  ConfigError,
  UpstreamError,
} from "../worker/coingecko.ts"
import { handleApi, type config } from "../worker/index.ts"
import { quote } from "../worker/quote.ts"

const signer = Keypair.generate()
const buyer = Keypair.generate().publicKey.toBase58()
const recipient = Keypair.generate().publicKey.toBase58()
const programId = Keypair.generate().publicKey.toBase58()
const requestId = "0123456789abcdef0123456789abcdef"
const env = {
  COINGECKO_PLAN: "mock",
  QUOTE_SIGNING_KEY: bs58.encode(signer.secretKey),
  QUOTE_RECIPIENT: recipient,
  PAID_PROGRAM_ID: programId,
  TICKET_PRICE_JPY: "500",
}
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

describe("quote bytes", () => {
  const fields = {
    programId,
    buyer,
    mint: SOL_MINT,
    amount: 20_833_334n,
    recipient,
    expiresAt: 1_765_000_000,
    requestId: Uint8Array.from({ length: 16 }, (_, i) => i),
  }
  test("encode places every field at the agreed offset and decodes back", () => {
    const bytes = encodeQuote(fields)
    expect(bytes).toHaveLength(QUOTE_LENGTH)
    expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe("LUSQUOT1")
    expect(bs58.encode(bytes.subarray(40, 72))).toBe(buyer)
    expect(new DataView(bytes.buffer).getBigUint64(104, true)).toBe(20_833_334n)
    expect(new DataView(bytes.buffer).getBigInt64(144, true)).toBe(1_765_000_000n)
    expect(bytes.subarray(152)).toEqual(fields.requestId)
    expect(decodeQuote(bytes)).toEqual(fields)
  })
  test("rejects a zero amount, a bad key and a short request ID", () => {
    expect(() => encodeQuote({ ...fields, amount: 0n })).toThrow(RangeError)
    expect(() => encodeQuote({ ...fields, buyer: "abc" })).toThrow(RangeError)
    expect(() => encodeQuote({ ...fields, requestId: new Uint8Array(8) })).toThrow(RangeError)
  })
})

describe("amounts", () => {
  test("rounds up so the shop never receives less than the ticket price", () => {
    expect(amountFor(500, 24_000, 9)).toBe(20_833_334n)
    expect(amountFor(500, 150, 6)).toBe(3_333_334n)
    expect(amountFor(500, 0.003, 5)).toBe(16_666_666_667n)
  })
  test("formats base units for people", () => {
    expect(formatUnits(20_833_334n, 9)).toBe("0.020834")
    expect(formatUnits(16_666_666_667n, 5)).toBe("166,666.66667")
    expect(formatUnits(3n, 9)).toBe("0.000000003")
  })
})

describe("real pools", () => {
  test("pools with big reserves but almost no trading are ignored", () => {
    // Shapes seen in CoinGecko onchain data for SOL on 2026-12-09.
    const pools = [
      { name: "MONERO / SOL", reserveUsd: 1_920_213_200, volume24hUsd: 3_174_816, trades24h: 178 },
      { name: "ETCHY / SOL", reserveUsd: 126_152_110, volume24hUsd: 1_568_170, trades24h: 126 },
      { name: "SOL / USDC", reserveUsd: 14_795_801, volume24hUsd: 70_414_047, trades24h: 73_230 },
      { name: "SOL / USDC", reserveUsd: 5_107_954, volume24hUsd: 13_455_786, trades24h: 49_515 },
      { name: "Bonk / SOL", reserveUsd: 80_031, volume24hUsd: 376, trades24h: 89 },
    ]
    const real = realPools(pools, 3)
    expect(real.top.map((p) => p.reserveUsd)).toEqual([14_795_801, 5_107_954])
    expect(real.ignored).toBe(3)
    expect(real.reserveUsd).toBe(14_795_801 + 5_107_954)
  })
})

describe("liquidity check", () => {
  const deep = {
    ticketUsd: 3.3,
    totalReserveUsd: 50e6,
    volume24hUsd: 20e6,
    change24h: 2,
    divergence: 0.001,
    pools: [{ reserveUsd: 30e6 }],
  }
  test("deep, steady markets are fine", () => {
    const verdict = assessLiquidity(deep)
    expect(verdict.level).toBe("ok")
    expect(verdict.reasons[0]).toContain("barely moves the price")
  })
  test("thin or jumpy markets get a caution with the reason", () => {
    expect(
      assessLiquidity({
        ...deep,
        totalReserveUsd: 100_000,
        volume24hUsd: 10_000,
        pools: [{ reserveUsd: 80_000 }],
      }).level,
    ).toBe("caution")
    const jumpy = assessLiquidity({ ...deep, change24h: -22 })
    expect(jumpy.level).toBe("caution")
    expect(jumpy.reasons.join()).toContain("-22%")
  })
  test("no pools, tiny pools or a price mismatch stop the payment", () => {
    expect(assessLiquidity({ ...deep, pools: [] }).level).toBe("stop")
    expect(assessLiquidity({ ...deep, totalReserveUsd: 5_000 }).level).toBe("stop")
    expect(assessLiquidity({ ...deep, pools: [{ reserveUsd: 200 }] }).level).toBe("stop")
    expect(assessLiquidity({ ...deep, divergence: 0.08 }).reasons.join()).toContain("8%")
  })
})

describe("quote service", () => {
  test("signs a SOL quote the Ed25519 program can verify", async () => {
    const result = await quote(
      env,
      { token: "sol", cluster: "devnet", buyer, requestId },
      { now: 1_765_000_000_000 },
    )
    expect(result.payable).toBe(true)
    expect(result.display.source).toBe("mock")
    expect(result.display.amountText).toBe("0.020834")
    const bytes = fromB64(result.quote!.bytes),
      signature = fromB64(result.quote!.signature)
    const decoded = decodeQuote(bytes)
    expect(decoded).toMatchObject({
      buyer,
      recipient,
      programId,
      mint: SOL_MINT,
      expiresAt: 1_765_000_120,
    })
    expect(Buffer.from(decoded.requestId).toString("hex")).toBe(requestId)
    expect(result.quote!.signer).toBe(signer.publicKey.toBase58())
    expect(ed25519.verify(signature, bytes, signer.publicKey.toBytes())).toBe(true)
    const ix = Ed25519Program.createInstructionWithPublicKey({
      publicKey: signer.publicKey.toBytes(),
      message: bytes,
      signature,
    })
    expect(ix.data.subarray(ix.data.length - QUOTE_LENGTH)).toEqual(Buffer.from(bytes))
  })
  test("USDC quotes carry the Devnet mint while pricing uses mainnet data", async () => {
    const result = await quote(env, { token: "usdc", cluster: "devnet", buyer, requestId })
    expect(result.quote!.mint).toBe(tokens.find((t) => t.id === "usdc")!.devnet!.mint)
    expect(result.display.token.mainnetMint).toBe("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")
    expect(result.quote!.amount).toBe("3333334")
  })
  test("quote-only tokens and failed liquidity checks are not signed", async () => {
    const jup = await quote(env, { token: "jup", cluster: "devnet", buyer, requestId })
    expect(jup).toMatchObject({ payable: false, blocked: "devnet" })
    expect(jup.quote).toBeUndefined()
    const wif = await quote(env, { token: "wif", cluster: "devnet", buyer, requestId })
    expect(wif.display.liquidity.level).toBe("stop")
    const noWallet = await quote(env, { token: "sol", cluster: "devnet" })
    expect(noWallet).toMatchObject({ payable: false, blocked: "wallet" })
  })
  test("rejects bad input", async () => {
    expect(
      await quote(env, { token: "doge", cluster: "devnet" }).then(
        () => null,
        (error: Error) => error,
      ),
    ).toHaveProperty("message", expect.stringContaining("token"))
    expect(
      await quote(env, { token: "sol", cluster: "testnet" }).then(
        () => null,
        (error: Error) => error,
      ),
    ).toHaveProperty("message", expect.stringContaining("Devnet"))
    expect(
      await quote(env, { token: "sol", cluster: "devnet", buyer: "nope", requestId }).then(
        () => null,
        (error: Error) => error,
      ),
    ).toHaveProperty("message", expect.stringContaining("address"))
  })
})

describe("CoinGecko client", () => {
  const reply =
    (body: unknown, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status })
  test("without a key it explains what is missing instead of calling out", () => {
    expect(() => coingeckoClient({})).toThrow(ConfigError)
    expect(() => coingeckoClient({ COINGECKO_API_KEY: "x", COINGECKO_PLAN: "free" })).toThrow(
      "demo or pro",
    )
  })
  test("uses the demo or pro host and header for the plan", async () => {
    const seen: [string, Record<string, string>][] = []
    const doFetch: PriceFetch = async (url, init) => {
      seen.push([url, init.headers])
      return new Response(JSON.stringify({ solana: { jpy: 1, usd: 1 } }))
    }
    priceCache.clear()
    await coingeckoClient(
      { COINGECKO_API_KEY: "k", COINGECKO_PLAN: "demo" },
      { fetch: doFetch },
    ).marketPrice("solana")
    await coingeckoClient(
      { COINGECKO_API_KEY: "k", COINGECKO_PLAN: "pro" },
      { fetch: doFetch },
    ).marketPrice("solana")
    expect(seen[0][0]).toStartWith(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=jpy,usd",
    )
    expect(seen[0][1]["x-cg-demo-api-key"]).toBe("k")
    expect(seen[1][0]).toStartWith("https://pro-api.coingecko.com/api/v3/")
    expect(seen[1][1]["x-cg-pro-api-key"]).toBe("k")
  })
  test("reads onchain prices and pool activity", async () => {
    priceCache.clear()
    const keyed = { COINGECKO_API_KEY: "k" }
    const price = await coingeckoClient(keyed, {
      fetch: reply({
        data: {
          attributes: {
            token_prices: { [SOL_MINT]: "160.5" },
            total_reserve_in_usd: { [SOL_MINT]: "1000000" },
            h24_volume_usd: { [SOL_MINT]: "5000" },
          },
        },
      }),
    }).onchainPrice(SOL_MINT)
    expect(price).toEqual({ usd: 160.5, totalReserveUsd: 1e6, volume24hUsd: 5000 })
    const pools = await coingeckoClient(keyed, {
      fetch: reply({
        data: [
          {
            attributes: {
              name: "SOL / BONK",
              reserve_in_usd: "10",
              volume_usd: { h24: "1" },
              transactions: { h24: { buys: 3, sells: 4 } },
            },
            relationships: { dex: { data: { id: "orca" } } },
          },
          {
            attributes: { name: "SOL / USDC", reserve_in_usd: "900", volume_usd: { h24: "50" } },
            relationships: { dex: { data: { id: "raydium" } } },
          },
        ],
        included: [{ id: "raydium", type: "dex", attributes: { name: "Raydium" } }],
      }),
    }).pools(SOL_MINT)
    expect(pools.map((p) => [p.name, p.dex, p.reserveUsd, p.trades24h])).toEqual([
      ["SOL / BONK", "orca", 10, 7],
      ["SOL / USDC", "Raydium", 900, 0],
    ])
  })
  test("reuses a recent answer when rate limited", async () => {
    priceCache.clear()
    let clock = 0,
      calls = 0
    const doFetch = async () =>
      ++calls === 1
        ? new Response(JSON.stringify({ solana: { jpy: 2, usd: 1 } }))
        : new Response("{}", { status: 429 })
    const client = () =>
      coingeckoClient({ COINGECKO_API_KEY: "k" }, { fetch: doFetch, now: () => clock })
    expect((await client().marketPrice("solana")).jpy).toBe(2)
    clock = 30_000
    await client().marketPrice("solana")
    expect(calls).toBe(1)
    clock = 120_000
    expect((await client().marketPrice("solana")).jpy).toBe(2)
    expect(calls).toBe(2)
    clock = 600_000
    expect(
      await client()
        .marketPrice("solana")
        .then(
          () => null,
          (error: Error) => error,
        ),
    ).toHaveProperty("message", expect.stringContaining("rate limit"))
  })
  test("turns rate limits and bad keys into readable errors", async () => {
    priceCache.clear()
    expect(
      await coingeckoClient({ COINGECKO_API_KEY: "k" }, { fetch: reply({}, 429) })
        .marketPrice("solana")
        .then(
          () => null,
          (error: Error) => error,
        ),
    ).toBeInstanceOf(UpstreamError)
    priceCache.clear()
    expect(
      await coingeckoClient({ COINGECKO_API_KEY: "k" }, { fetch: reply({}, 401) })
        .marketPrice("solana")
        .then(
          () => null,
          (error: Error) => error,
        ),
    ).toHaveProperty("message", expect.stringContaining("API key"))
  })
})

describe("API routes", () => {
  const call = (path: string, init: RequestInit, e: Parameters<typeof handleApi>[1] = env) =>
    handleApi(new Request("http://x" + path, init), e)
  test("config names what is missing without failing", async () => {
    const response = await call("/api/pay/config", { method: "GET" }, {})
    expect(response.status).toBe(200)
    const body = (await response.json()) as ReturnType<typeof config>
    expect(body.problems.join()).toContain("COINGECKO_API_KEY")
    expect(body.problems.join()).toContain("QUOTE_SIGNING_KEY")
    expect(body.tokens.map((t) => t.id)).toEqual(["sol", "usdc", "jup", "bonk", "wif"])
    expect(JSON.stringify(body)).not.toContain("secret")
  })
  test("a quote without a CoinGecko key is a 503 with a readable message", async () => {
    const response = await call(
      "/api/pay/quote",
      { method: "POST", body: JSON.stringify({ token: "sol", cluster: "devnet" }) },
      {},
    )
    expect(response.status).toBe(503)
    expect(((await response.json()) as { error: string }).error).toContain("COINGECKO_API_KEY")
  })
  test("a quote never returns the signing key", async () => {
    const response = await call("/api/pay/quote", {
      method: "POST",
      body: JSON.stringify({ token: "sol", cluster: "devnet", buyer, requestId }),
    })
    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain(env.QUOTE_SIGNING_KEY)
  })
})

describe("contracts client compatibility", () => {
  test("server quotes are byte-identical to contracts encodeQuote and build draw_paid", async () => {
    const nft = await import("../src/contracts/coin-nft.ts")
    const { Connection, PublicKey } = await import("@solana/web3.js")
    const onchain = { ...env, PAID_PROGRAM_ID: nft.programId.toBase58() }
    const result = await quote(
      onchain,
      { token: "usdc", cluster: "devnet", buyer, requestId },
      { now: 1_765_000_000_000 },
    )
    const bytes = fromB64(result.quote!.bytes)
    const theirs = nft.encodeQuote({
      buyer: new PublicKey(buyer),
      mint: new PublicKey(result.quote!.mint),
      amount: BigInt(result.quote!.amount),
      treasury: new PublicKey(recipient),
      expiresAt: result.quote!.expiresAt,
      requestId: Uint8Array.from(Buffer.from(requestId, "hex")),
    })
    expect(Buffer.from(bytes).equals(theirs)).toBe(true)
    const [verify, draw] = await nft.drawPaidInstructions(new Connection("http://127.0.0.1:1"), {
      quote: bytes,
      signature: fromB64(result.quote!.signature),
      quoteSigner: signer.publicKey,
      tokenProgram: new PublicKey(result.quote!.tokenProgram!),
    })
    expect(verify.programId.toBase58()).toBe("Ed25519SigVerify111111111111111111111111111")
    expect(draw.programId.equals(nft.programId)).toBe(true)
    expect(draw.keys[0].pubkey.toBase58()).toBe(buyer)
    expect(draw.keys[5].pubkey.toBase58()).toBe(recipient)
  })
})
