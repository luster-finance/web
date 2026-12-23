// The chain and the draw API of a test, answered inside the browser context. The built page reads them as if they
// were the public RPC and the Worker.
import type { Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import { decodeQuote } from "../src/contracts/idl/sdk/payments.mts"
import { drawPrice } from "../src/gacha/draw-price"
import { testChain } from "../tests/purchase-fixture"
import { injectWallet } from "./wallet"

export const price = drawPrice()!
export const RENT_PER_BYTE = 2_575

/** Serves the chain as JSON-RPC, the draw API, and a wallet the page can connect with `?signer=injected`. */
export async function serve(page: Page, chain = testChain()) {
  await chain.ready()
  const signed: Uint8Array[] = []
  const control = {
    intake: "open" as "open" | "stopped" | "unavailable",
    /** Fails every read of the chain, as a busy public RPC does. */
    unreadable: false,
    decline: false,
    balance: 1_000_000_000,
    quoted: [] as bigint[],
  }
  await injectWallet(page, chain.wallet, {
    beforeSign(bytes) {
      if (control.decline) throw new Error("User rejected the request.")
      signed.push(bytes)
    },
  })
  const { rpc } = chain
  const account = (value: Awaited<ReturnType<typeof rpc.getAccountInfo>>) =>
    value && {
      owner: value.owner.toBase58(),
      data: [value.data.toString("base64"), "base64"],
      executable: false,
      lamports: 1,
      rentEpoch: 0,
      space: value.data.length,
    }
  const key = (address: string) => new PublicKey(address)
  const context = () => ({ slot: chain.slot() })
  const methods: Record<string, (params: never[]) => unknown> = {
    getGenesisHash: () => rpc.getGenesisHash(),
    getBalance: () => ({ context: context(), value: control.balance }),
    getMinimumBalanceForRentExemption: ([size]) => (Number(size) + 128) * RENT_PER_BYTE,
    getLatestBlockhash: async () => ({
      context: context(),
      value: await rpc.getLatestBlockhash(),
    }),
    getEpochInfo: async () => ({
      ...(await rpc.getEpochInfo()),
      epoch: 1,
      slotIndex: 1,
      slotsInEpoch: 432_000,
    }),
    getAccountInfo: async ([address]) => ({
      context: context(),
      value: account(await rpc.getAccountInfo(key(address))),
    }),
    getMultipleAccounts: async ([addresses]) => ({
      context: context(),
      value: await Promise.all(
        (addresses as string[]).map(async (address) =>
          account(await rpc.getAccountInfo(key(address))),
        ),
      ),
    }),
    getSignatureStatuses: async ([signatures]) => ({
      context: context(),
      value: (await rpc.getSignatureStatuses(signatures)).value.map(
        (status) => status && { ...status, confirmations: null },
      ),
    }),
    getSignaturesForAddress: async ([address, options]) =>
      (await rpc.getSignaturesForAddress(key(address), options ?? {})).map((entry) => ({
        ...entry,
        memo: null,
        blockTime: 1,
      })),
    getTransaction: ([signature]) => chain.transaction(signature),
    sendTransaction: ([raw]) => rpc.sendRawTransaction(Buffer.from(raw, "base64")),
  }
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (control.unreadable && method !== "getBalance")
      return route.fulfill({ status: 429, body: "Too many requests" })
    if (!Object.hasOwn(methods, method)) throw new Error(`The chain has no ${method}`)
    try {
      const result = await methods[method]!(params ?? [])
      await route.fulfill({ json: { jsonrpc: "2.0", id, result } })
    } catch (error) {
      if (error instanceof TypeError) return route.abort()
      const { message, logs } = error as { message: string; logs?: string[] }
      await route.fulfill({
        json: { jsonrpc: "2.0", id, error: { code: -32002, message, data: { err: {}, logs } } },
      })
    }
  })
  await page.route("**/api/gacha/status", (route) =>
    route.fulfill({
      status: control.intake === "unavailable" ? 503 : 200,
      json: { state: control.intake },
    }),
  )
  await page.route("**/api/gacha/quote", async (route) => {
    if (control.intake !== "open")
      return route.fulfill({ status: 503, json: { state: control.intake } })
    const { requestId } = route.request().postDataJSON()
    const quote = await chain.quote({ requestId, price })
    const { amount, expiresAt } = decodeQuote(quote.quote)
    control.quoted.push(amount)
    await route.fulfill({
      json: {
        state: "signed",
        serverTime: quote.serverTime,
        expiresAt: Number(expiresAt),
        amount: String(amount),
        quote: Buffer.from(quote.quote).toString("base64"),
        signature: Buffer.from(quote.signature).toString("base64"),
        signer: quote.quoteSigner.toBase58(),
      },
    })
  })
  return { chain, signed, control }
}
