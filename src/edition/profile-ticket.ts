import { Buffer } from "buffer"

import { Program } from "@anchor-lang/core"
import { Connection, PublicKey, SolanaJSONRPCError, SystemProgram } from "@solana/web3.js"

import { clusters } from "../clusters"
import * as draw from "../contracts/idl/sdk/gacha.mts"
import idl from "../contracts/idl/sdk/idl/gacha.json" with { type: "json" }
import type { Gacha } from "../contracts/idl/sdk/types/gacha"
import type { OpenPurchase } from "../gacha/purchase-record"
import { fetchRpc, retryDelay, RpcRateLimit } from "../gacha/purchase-rpc"
import { SIZE } from "../inventory/v3"
import { wait } from "./pack-opening/effects"

let retryAt = 0

/** Read only the information needed to withhold this wallet's unopened coin. */
export async function unopenedCoin(
  open: OpenPurchase,
  buyer: string,
  minContextSlot: number | null,
  lifetime: AbortSignal,
): Promise<number | null> {
  const unavailable = () => new Error("The unopened ticket could not be read")
  if (!minContextSlot || !Number.isSafeInteger(minContextSlot) || minContextSlot < 1)
    throw unavailable()
  const requestId = Buffer.from(open.requestId, "hex")
  const address = draw.machineTicket(draw.poolAddress, new PublicKey(buyer), requestId)
  if (address.toBase58() !== open.ticket) throw unavailable()
  const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)])
  const connection = new Connection(clusters.devnet.rpc, {
    disableRetryOnRateLimit: true,
    fetch: (async (input, init) => {
      deadline.throwIfAborted()
      if (Date.now() < retryAt) throw unavailable()
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(8_000)])
      return fetchRpc(input, { ...init, signal }).catch((error: unknown) => {
        if (error instanceof RpcRateLimit)
          retryAt = Date.now() + (retryDelay(error.retryAfter) ?? 5_000)
        throw error
      })
    }) as typeof fetch,
  })
  const read = () =>
    connection
      .getAccountInfoAndContext(address, { commitment: "confirmed", minContextSlot })
      .catch((error: unknown) => {
        if (error instanceof SolanaJSONRPCError && error.code === -32016) return null
        throw error
      })
  let snapshot = await read()
  for (let retry = 0; (!snapshot || snapshot.context.slot < minContextSlot) && retry < 3; retry++) {
    await wait(2_000, deadline)
    snapshot = await read()
  }
  if (!snapshot || snapshot.context.slot < minContextSlot) throw unavailable()
  const { value } = snapshot
  globalThis.Buffer ??= Buffer // Anchor's Borsh enum decoder uses the global.
  const closed = !value || (!value.data.length && value.owner.equals(SystemProgram.programId))
  if (!closed) {
    if (!value.owner.equals(draw.gachaProgram)) throw unavailable()
    const coder = new Program<Gacha>(idl, { connection }).coder.accounts
    const ticket = coder.decode("ticket", value.data)
    if (
      ticket.buyer.toBase58() !== buyer ||
      !ticket.pool.equals(draw.poolAddress) ||
      !Buffer.from(ticket.requestId).equals(requestId)
    )
      throw unavailable()
    if ("pending" in ticket.state || "refunded" in ticket.state) return null
    if (!("won" in ticket.state)) throw unavailable()
    const serial = ticket.position
    if (serial >= 1 && serial <= SIZE && ticket.asset.equals(draw.assetAddress(serial)))
      return serial
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise<void>((resolve) => setTimeout(resolve, 5_000))
    const { data } = await draw.readEcvrfDraw(connection, {
      ticket: address,
      purchaseSignature: open.signature,
    })
    if (data.buyer !== buyer || data.requestId !== open.requestId) throw unavailable()
    if (data.status === "refunded" && closed) return null
    if (data.status === "settled") {
      const { admission, settlement, candidates } = data.ecvrf
      return draw.verifyEcvrfDelivery(admission, settlement, candidates).position
    }
    if (data.status !== "pending") break
  }
  throw unavailable()
}
