import { BN, Program } from "@anchor-lang/core"
import type { Page } from "@playwright/test"
import { Connection, PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import {
  assetAddress,
  ecvrfRecordAddress,
  gachaProgram,
  machineTicket,
  poolAddress,
} from "../src/contracts/idl/sdk/gacha.mts"
import idl from "../src/contracts/idl/sdk/idl/gacha.json" with { type: "json" }
import { firstWallet, useTestWallet } from "./read-only-wallet"
import { purchaseKey, savedPurchase } from "./saved-purchase"

export const serial = 52
export const indexSlot = 2_000
const requestId = "1".repeat(32)
const ticket = machineTicket(poolAddress, new PublicKey(firstWallet), Buffer.from(requestId, "hex"))
const open = {
  ticket: ticket.toBase58(),
  requestId,
  paid: 1_000_000,
  signature: "2".repeat(88),
  lastValidBlockHeight: 1,
  confirmed: true,
}
export const result = savedPurchase(firstWallet, { ticket: open.ticket, serial })

const coder = new Program(idl, { connection: new Connection("http://127.0.0.1:1") }).coder.accounts

export async function ticketAccount(state: "pending" | "won" | "refunded") {
  const position = state === "won" ? serial : 0
  const data = await coder.encode("ticket", {
    pool: poolAddress,
    buyer: new PublicKey(firstWallet),
    requestId: [...Buffer.from(requestId, "hex")],
    bump: 1,
    oddsVersion: new BN(0),
    seed: Array(32).fill(0),
    randomness: ecvrfRecordAddress(ticket),
    deadlineSlot: new BN(2100),
    paymentMint: PublicKey.default,
    amount: new BN(open.paid),
    treasury: PublicKey.default,
    claimed: false,
    state: { [state]: {} },
    asset: position ? assetAddress(position) : PublicKey.default,
    tier: 0,
    position,
    declaredValue: new BN(0),
    buybackAmount: new BN(0),
    buybackUntil: new BN(0),
    availableBefore: Array(4).fill(new BN(0)),
    weights: [1, 0, 0, 0],
  })
  return {
    owner: gachaProgram.toBase58(),
    lamports: 1,
    executable: false,
    rentEpoch: 0,
    data: [data.toString("base64"), "base64"],
  }
}

export async function profileFixture(
  page: Page,
  options: {
    saved?: boolean
    unopened?: boolean
    serials?: number[]
    state?: "pending" | "won" | "refunded" | "old" | "limited" | "closed" | "failed" | "timeout"
    wait?: Promise<void>
    waitForIndex?: Promise<void>
    missingSlot?: boolean
    savedSerial?: number
  } = {},
) {
  const {
    saved = true,
    unopened = true,
    serials = [serial],
    state = "won",
    wait,
    waitForIndex,
    missingSlot,
    savedSerial = serial,
  } = options
  const operations: { method: string; params: unknown[] }[] = []
  const replies: string[] = []
  const writes: string[] = []
  await useTestWallet(page)
  await page.addInitScript(
    ([key, value]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value)
    },
    [
      purchaseKey(firstWallet),
      JSON.stringify({
        open: unopened ? open : undefined,
        results: saved ? [{ ...result, serial: savedSerial }] : [],
        refunds: [],
      }),
    ],
  )
  await page.route("**/api/v3/inventory?*owner=*", async (route) => {
    await waitForIndex
    const url = new URL(route.request().url())
    const page = Number(url.searchParams.get("page"))
    const owned = url.searchParams.get("owner") === firstWallet ? serials : [serial]
    replies.push("inventory")
    await route.fulfill({
      json: {
        index: missingSlot ? {} : { indexedSlot: indexSlot },
        total: owned.length,
        pages: Math.max(1, Math.ceil(owned.length / 20)),
        items: owned.slice((page - 1) * 20, page * 20).map((serial) => ({ serial })),
      },
    })
  })
  const value = await ticketAccount(state === "pending" || state === "refunded" ? state : "won")
  await page.route(clusters.devnet.rpc, async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    operations.push({ method, params })
    if (method === "getAccountInfo" && params[0] === open.ticket) {
      replies.push("ticket")
      await wait
      if (state === "timeout") return route.abort().catch(() => {})
      if (state === "limited")
        return route.fulfill({
          status: 429,
          headers: { "retry-after": "60", "access-control-expose-headers": "retry-after" },
        })
      if (state === "failed") return route.fulfill({ status: 503 })
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            context: { slot: state === "old" ? indexSlot - 1 : indexSlot },
            value: state === "closed" ? null : value,
          },
        },
      })
    }
    if (method === "getMultipleAccounts" && params[0][0] === open.ticket)
      return route.fulfill({ status: 503 })
    if (/sendTransaction|signTransaction|requestAirdrop/.test(method)) writes.push(method)
    return route.fulfill({ json: { jsonrpc: "2.0", id, result: { value: 0 } } })
  })
  await page.route(/\/api\/gacha\/quote|\/api\/v3\/refresh/, (route) => {
    writes.push(route.request().url())
    return route.abort()
  })
  return { open, operations, replies, writes }
}

export async function updatePurchase(page: Page, opened: boolean) {
  await page.evaluate(
    ([key, saved, clear]) => {
      const record = JSON.parse(localStorage.getItem(key)!)
      if (clear) delete record.open
      record.results = [saved]
      localStorage.setItem(key, JSON.stringify(record))
    },
    [purchaseKey(firstWallet), result, opened] as const,
  )
}
