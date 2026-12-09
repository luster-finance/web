import { ed25519 } from "@noble/curves/ed25519"
import bs58 from "bs58"

import {
  amountFor,
  assessLiquidity,
  encodeQuote,
  formatUnits,
  realPools,
} from "../src/pay/quote.ts"
import { tokenById, tokens } from "../src/pay/tokens.ts"
import { coingeckoClient, ConfigError } from "./coingecko.ts"
import type { PayEnv } from "./env"
import { mockClient } from "./mock-coingecko.ts"

export class BadRequest extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BadRequest"
  }
}

export const ticketPriceJpy = (env: PayEnv) => {
  const jpy = Number(env.TICKET_PRICE_JPY ?? 500)
  if (!Number.isInteger(jpy) || jpy <= 0)
    throw new ConfigError("TICKET_PRICE_JPY は正の整数（円）にしてください。")
  return jpy
}

export const clientFor = (env: PayEnv, options?: Parameters<typeof coingeckoClient>[1]) =>
  env.COINGECKO_PLAN === "mock" ? mockClient(tokens) : coingeckoClient(env, options)

// QUOTE_SIGNING_KEY: a Solana secret key, base58 (64 bytes) or the JSON byte array solana-keygen writes.
export function signerFrom(env: PayEnv) {
  const raw = env.QUOTE_SIGNING_KEY?.trim()
  if (!raw)
    throw new ConfigError("QUOTE_SIGNING_KEY が設定されていないため、見積りに署名できません。")
  let secret
  try {
    secret = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw)
  } catch {
    secret = null
  }
  if (secret?.length !== 64)
    throw new ConfigError("QUOTE_SIGNING_KEY は 64 バイトの Solana 秘密鍵にしてください。")
  const seed = secret.slice(0, 32)
  const publicKey = ed25519.getPublicKey(seed)
  if (bs58.encode(publicKey) !== bs58.encode(secret.slice(32)))
    throw new ConfigError("QUOTE_SIGNING_KEY の公開鍵部分が秘密鍵と一致しません。")
  return {
    publicKey: bs58.encode(publicKey),
    sign: (message: Uint8Array) => ed25519.sign(message, seed),
  }
}

const isKey = (value: unknown): value is string => {
  try {
    return typeof value === "string" && bs58.decode(value).length === 32
  } catch {
    return false
  }
}
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

function parse(input: unknown) {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const token = tokenById(body?.token)
  if (!token) throw new BadRequest("支払いに使うトークンを選んでください。")
  if (body.cluster !== "devnet")
    throw new BadRequest("有料の券は今のところ Solana Devnet だけで使えます。")
  if (body.buyer != null && !isKey(body.buyer))
    throw new BadRequest("ウォレットのアドレスが正しくありません。")
  if (
    body.requestId != null &&
    (typeof body.requestId !== "string" || !/^[0-9a-f]{32}$/.test(body.requestId))
  )
    throw new BadRequest("request ID は16バイトの16進数です。")
  return { token, buyer: body.buyer ?? null, requestId: body.requestId ?? null }
}

// Prices one ticket in the chosen token from CoinGecko data and, when it can be paid, signs the quote.
export async function quote(
  env: PayEnv,
  body: unknown,
  { client = clientFor(env), now = Date.now() } = {},
) {
  const { token, buyer, requestId } = parse(body)
  const ticketJpy = ticketPriceJpy(env)
  const [market, onchain, allPools] = await Promise.all([
    client.marketPrice(token.coingeckoId),
    client.onchainPrice(token.mint),
    client.pools(token.mint),
  ])
  const pools = realPools(allPools)
  const jpyPerUsd = market.jpy / market.usd
  const onchainJpy = onchain.usd * jpyPerUsd
  const divergence = onchainJpy / market.jpy - 1
  const liquidity = assessLiquidity({
    ticketUsd: ticketJpy / jpyPerUsd,
    totalReserveUsd: pools.reserveUsd,
    volume24hUsd: pools.volume24hUsd,
    change24h: market.change24h,
    divergence,
    pools: pools.top,
  })
  const amount = amountFor(ticketJpy, market.jpy, token.decimals)
  const display = {
    token: {
      id: token.id,
      symbol: token.symbol,
      name: token.name,
      decimals: token.decimals,
      mainnetMint: token.mint,
    },
    ticketJpy,
    priceJpy: market.jpy,
    onchainPriceJpy: onchainJpy,
    divergence,
    change24h: market.change24h,
    amount: amount.toString(),
    amountText: formatUnits(amount, token.decimals),
    liquidity,
    totalReserveUsd: pools.reserveUsd,
    volume24hUsd: pools.volume24hUsd,
    pools: pools.top,
    ignoredPools: pools.ignored,
    source: client.plan === "mock" ? "mock" : "coingecko",
    fetchedAt: new Date(now).toISOString(),
  }
  const blocked = !token.devnet
    ? "devnet"
    : liquidity.level === "stop"
      ? "liquidity"
      : !buyer || !requestId
        ? "wallet"
        : null
  if (blocked || !token.devnet || !buyer || !requestId)
    return { payable: false as const, blocked, display }

  const signer = signerFrom(env)
  const recipient = env.QUOTE_RECIPIENT,
    programId = env.PAID_PROGRAM_ID
  if (!isKey(recipient))
    throw new ConfigError("QUOTE_RECIPIENT（受取先ウォレット）が設定されていません。")
  if (!isKey(programId))
    throw new ConfigError("PAID_PROGRAM_ID（有料抽選のプログラム）が設定されていません。")
  const ttl = Number(env.QUOTE_TTL_SECONDS ?? 120)
  const fields = {
    programId,
    buyer,
    mint: token.devnet.mint,
    amount,
    recipient,
    expiresAt: Math.floor(now / 1000) + ttl,
    requestId: Uint8Array.from(requestId.match(/../g)!, (b) => parseInt(b, 16)),
  }
  const bytes = encodeQuote(fields)
  return {
    payable: true as const,
    display,
    quote: {
      bytes: toBase64(bytes),
      signature: toBase64(signer.sign(bytes)),
      signer: signer.publicKey,
      programId,
      buyer,
      mint: fields.mint,
      amount: amount.toString(),
      recipient,
      expiresAt: fields.expiresAt,
      requestId,
      native: !!token.devnet.native,
      tokenProgram: token.devnet.tokenProgram ?? null,
    },
  }
}
