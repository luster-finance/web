import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js"

import {
  digest,
  encodeEcvrfQuote,
  encodeTimedRequestId,
  machineTicket,
  poolAddress,
} from "../src/contracts/idl/sdk/gacha.mts"
import { decodeQuote, nativeMint, readPaidConfig } from "../src/contracts/idl/sdk/payments.mts"
import { drawPrice } from "../src/gacha/draw-price.ts"
import type { DrawQuoteReply, IntakeReply } from "../src/gacha/draw-quote.ts"
import { fromHex, toHex } from "../src/hex.ts"
import type { GachaEnv } from "./env"
import { BadRequest, isKey, signerFrom, toBase64 } from "./quote-signer.ts"
import type { StopReason } from "./settler-api.ts"
import { rpcClient } from "./v3/indexer.ts"

const QUOTE_SECONDS = 90
const MAX_QUOTE_TTL = 3_600n
const SETTLER_TIMEOUT_MS = 2_000
const CHAIN_TIMEOUT_MS = 5_000
/** Short enough that a silent RPC leaves time to read the chain from the next one. */
const RPC_TIMEOUT_MS = 2_000
const pool = poolAddress.toBase58()
const unixNow = () => Math.floor(Date.now() / 1000)

/** Logs a fixed word only: the underlying errors can name the RPC host. */
function unavailable(cause: string) {
  console.warn({ message: "draw-unavailable", cause })
  return { state: "unavailable" } as const
}

function parse(input: unknown) {
  const { buyer, requestId } = (input && typeof input === "object" ? input : {}) as Record<
    string,
    unknown
  >
  if (!isKey(buyer)) throw new BadRequest("The wallet address is not valid.")
  if (typeof requestId !== "string" || !/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/.test(requestId))
    throw new BadRequest("The request ID must be 8 or 16 bytes of hex.")
  return { buyer, requestId }
}

/** Null when the setting is missing or any entry is mistyped, so a mistake never opens sales to everyone. */
function allowedBuyers(setting = ""): Set<string> | "everyone" | null {
  if (setting.trim() === "*") return "everyone"
  const entries = setting.split(",").map((entry) => entry.trim())
  return entries.every(isKey) ? new Set(entries) : null
}

/** One IPv6 client usually holds a whole /64, so those addresses share one count. */
function networkOf(ip: string) {
  if (!ip.includes(":")) return ip
  const [head, tail] = ip.split("::").map((part) => part.split(":").filter(Boolean))
  const zeros = tail ? Array(8 - head.length - tail.length).fill("0") : []
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(":")
}

/** SDK reads go through the Worker's RPC client, which holds the URLs and fails over between them. */
function chainConnection(urls: string) {
  const rpc = rpcClient(urls, undefined, undefined, RPC_TIMEOUT_MS)
  const send = async (_url: unknown, init: { body: string }) => {
    const { id, method, params } = JSON.parse(init.body)
    return Response.json({ jsonrpc: "2.0", id, result: await rpc.call(method, params) })
  }
  return new Connection("https://rpc.invalid", {
    commitment: "confirmed",
    fetch: send as unknown as typeof fetch,
  })
}

const stopReasons: Record<StopReason, true> = {
  late: true,
  refunded: true,
  funds: true,
  limit: true,
}

async function within<T>(ms: number, call: () => Promise<T>): Promise<T> {
  let timer
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out")), ms)
  })
  try {
    return await Promise.race([call(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Anything but a well-formed answer in time counts as unavailable. */
async function askSettler(
  call: () => Promise<unknown>,
  accepts: (reply: Record<string, unknown>) => boolean,
) {
  let reply
  try {
    reply = await within(SETTLER_TIMEOUT_MS, call)
  } catch {
    return unavailable("settler")
  }
  if (!reply || typeof reply !== "object") return unavailable("settler")
  const answer = reply as Record<string, unknown>
  if (accepts(answer)) return { state: "accepted" } as const
  const { state, since, reason } = answer
  if (
    state !== "stopped" ||
    !Number.isSafeInteger(since) ||
    !Object.hasOwn(stopReasons, String(reason))
  )
    return unavailable("settler")
  console.warn({ message: "draw-stopped", reason, since })
  return { state } as const
}

/** GET /api/gacha/status: whether new draws are accepted. Creates no reservation. */
export async function drawIntake(
  { SETTLER: settler, QUOTE_BUYERS }: GachaEnv,
  buyer: string | null,
): Promise<IntakeReply | { state: "paused" }> {
  const buyers = allowedBuyers(QUOTE_BUYERS)
  if (buyers && buyers !== "everyone" && (buyer === null || !buyers.has(buyer)))
    return { state: "paused" }
  if (!settler) return unavailable("settler-binding")
  const { state } = await askSettler(
    () => settler.status(pool),
    (reply) => reply.state === "open",
  )
  return { state: state === "accepted" ? "open" : state }
}

/** POST /api/gacha/quote: signs the fixed price for one draw once the settlement Worker has reserved it. */
export async function drawQuote(
  env: GachaEnv,
  body: unknown,
  clientIp: string,
): Promise<DrawQuoteReply> {
  const { buyer, requestId } = parse(body)
  const buyers = allowedBuyers(env.QUOTE_BUYERS)
  if (!buyers) return unavailable("buyers-setting")
  if (buyers !== "everyone" && !buyers.has(buyer)) return unavailable("buyer-not-allowed")
  if (env.QUOTE_REQUEST_ID === "timed-only" && requestId.length === 32)
    return { state: "reload", reason: "LegacyRequestId" }
  if (env.QUOTE_REQUEST_ID && !["compatible", "timed-only"].includes(env.QUOTE_REQUEST_ID))
    return unavailable("request-id-setting")
  const amount = drawPrice()
  if (amount === null) return unavailable("price-setting")
  const settler = env.SETTLER
  if (!settler) return unavailable("settler-binding")
  if (!env.V3_RPC_URLS) return unavailable("rpc-setting")
  let signer: ReturnType<typeof signerFrom>
  try {
    signer = signerFrom(env)
  } catch {
    return unavailable("signing-key")
  }
  // In this order, so a request refused for its network or buyer does not use up the total.
  const limits = [
    { by: "network", limiter: env.QUOTE_IP_LIMITER, key: networkOf(clientIp) },
    { by: "buyer", limiter: env.QUOTE_BUYER_LIMITER, key: buyer },
    { by: "total", limiter: env.QUOTE_TOTAL_LIMITER, key: "all" },
  ]
  if (buyers === "everyone" && limits.some(({ limiter }) => !limiter))
    return unavailable("rate-limit-binding")
  try {
    for (const { by, limiter, key } of limits)
      if (limiter && !(await limiter.limit({ key })).success) {
        console.warn({ message: "draw-limited", by })
        return { state: "limited" }
      }
  } catch {
    return unavailable("rate-limit")
  }

  const expiresAt = unixNow() + QUOTE_SECONDS
  const connection = chainConnection(env.V3_RPC_URLS)
  const buyerKey = new PublicKey(buyer)
  const nonce =
    requestId.length === 16
      ? encodeTimedRequestId(expiresAt, Buffer.from(requestId, "hex"))
      : fromHex(requestId)
  let config, bytes, clock
  try {
    ;[config, bytes, clock] = await within(CHAIN_TIMEOUT_MS, () =>
      Promise.all([
        readPaidConfig(connection),
        encodeEcvrfQuote(connection, poolAddress, {
          buyer: buyerKey,
          mint: nativeMint,
          amount,
          expiresAt,
          requestId: nonce,
        }),
        connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "finalized"),
      ]),
    )
  } catch {
    return unavailable("chain")
  }
  // Clock's signed unix_timestamp is the fifth 8-byte field, after slot and epoch information.
  if (clock?.data.length !== 40) return unavailable("chain-clock")
  if (BigInt(expiresAt) > clock.data.readBigInt64LE(32) + MAX_QUOTE_TTL)
    return { state: "stopped", reason: "QuoteTtlTooLong" }
  if (config?.quoteSigner.toBase58() !== signer.publicKey) return unavailable("signer-mismatch")

  // Two buyers can send the same request ID for two tickets, so the reservation is named after the ticket.
  const ticket = machineTicket(poolAddress, buyerKey, nonce)
  const reservationId = toHex(digest(ticket.toBytes()).subarray(0, 16))
  const reservation = await askSettler(
    () => settler.reserve({ pool, requestId: reservationId, expiresAt }),
    (reply) =>
      reply.state === "reserved" &&
      Number.isSafeInteger(reply.expiresAt) &&
      Number(reply.expiresAt) >= expiresAt,
  )
  if (reservation.state !== "accepted") return reservation
  return {
    state: "signed",
    serverTime: unixNow(),
    expiresAt,
    amount: decodeQuote(bytes).amount.toString(),
    quote: toBase64(bytes),
    signature: toBase64(signer.sign(bytes)),
    signer: signer.publicKey,
  }
}
