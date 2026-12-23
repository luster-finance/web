import { Connection, PublicKey } from "@solana/web3.js"

import { encodeEcvrfQuote, poolAddress } from "../src/contracts/idl/sdk/gacha.mts"
import { decodeQuote, nativeMint, readPaidConfig } from "../src/contracts/idl/sdk/payments.mts"
import { drawPrice } from "../src/gacha/draw-price.ts"
import type { DrawQuoteReply, IntakeReply } from "../src/gacha/draw-quote.ts"
import { fromHex } from "../src/nft.ts"
import type { GachaEnv } from "./env"
import { BadRequest, isKey, signerFrom, toBase64 } from "./quote.ts"
import type { StopReason } from "./settler-api.ts"
import { rpcClient } from "./v3/indexer.ts"

const QUOTE_SECONDS = 90
const SETTLER_TIMEOUT_MS = 2_000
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
  if (typeof requestId !== "string" || !/^[0-9a-f]{32}$/.test(requestId))
    throw new BadRequest("The request ID must be 16 bytes of hex.")
  return { buyer, requestId }
}

/** Null when the setting is missing or any entry is mistyped, so a mistake never opens sales to everyone. */
function allowedBuyers(setting = ""): { has(buyer: string): boolean } | null {
  if (setting.trim() === "*") return { has: () => true }
  const entries = setting.split(",").map((entry) => entry.trim())
  return entries.every(isKey) ? new Set(entries) : null
}

/** SDK reads go through the Worker's RPC client, which holds the URLs and fails over between them. */
function chainConnection(urls: string) {
  const rpc = rpcClient(urls)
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

/** Anything but a well-formed answer in time counts as unavailable. */
async function askSettler(
  call: () => Promise<unknown>,
  accepts: (reply: Record<string, unknown>) => boolean,
) {
  let timer
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, SETTLER_TIMEOUT_MS, null)
  })
  let reply
  try {
    reply = await Promise.race([call(), timeout])
  } catch {
    return unavailable("settler")
  } finally {
    clearTimeout(timer)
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
export async function drawIntake({ SETTLER: settler }: GachaEnv): Promise<IntakeReply> {
  if (!settler) return unavailable("settler-binding")
  const { state } = await askSettler(
    () => settler.status(pool),
    (reply) => reply.state === "open",
  )
  return { state: state === "accepted" ? "open" : state }
}

/** POST /api/gacha/quote: signs the fixed price for one draw once the settlement Worker has reserved it. */
export async function drawQuote(env: GachaEnv, body: unknown): Promise<DrawQuoteReply> {
  const { buyer, requestId } = parse(body)
  const buyers = allowedBuyers(env.QUOTE_BUYERS)
  if (!buyers) return unavailable("buyers-setting")
  if (!buyers.has(buyer)) return unavailable("buyer-not-allowed")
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

  const expiresAt = unixNow() + QUOTE_SECONDS
  const connection = chainConnection(env.V3_RPC_URLS)
  let config, bytes
  try {
    ;[config, bytes] = await Promise.all([
      readPaidConfig(connection),
      encodeEcvrfQuote(connection, poolAddress, {
        buyer: new PublicKey(buyer),
        mint: nativeMint,
        amount,
        expiresAt,
        requestId: fromHex(requestId),
      }),
    ])
  } catch {
    return unavailable("chain")
  }
  if (config?.quoteSigner.toBase58() !== signer.publicKey) return unavailable("signer-mismatch")

  const reservation = await askSettler(
    () => settler.reserve({ pool, requestId, expiresAt }),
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
