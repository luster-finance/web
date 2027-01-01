// The chain and the draw API of a test, answered inside the browser context. The built page reads them as if they
// were the public RPC and the Worker.
import type { Page } from "@playwright/test"
import { PublicKey, SYSVAR_SLOT_HASHES_PUBKEY, Transaction } from "@solana/web3.js"

import { designRequest } from "../scripts/design-review/worker"
import { clusters } from "../src/clusters"
import type { EcvrfProof } from "../src/contracts/idl/sdk/gacha.mts"
import { decodeQuote } from "../src/contracts/idl/sdk/payments.mts"
import { drawPrice } from "../src/gacha/draw-price"
import { fixtureRpcError, testChain } from "../tests/purchase-fixture"
import { injectWallet } from "./wallet"

export const price = drawPrice()!
export const RENT_PER_BYTE = 2_575

/** Serves the chain as JSON-RPC, the draw API, and a wallet the page can connect with `?signer=injected`. */
export async function serve(
  page: Page,
  chain = testChain(),
  {
    injectSigner = true,
    proofFromWorker = false,
    augment,
  }: {
    injectSigner?: boolean
    proofFromWorker?: boolean
    augment?: (transaction: Transaction) => void
  } = {},
) {
  await chain.ready()
  const signed: Uint8Array[] = []
  const control = {
    intake: "open" as "open" | "stopped" | "unavailable",
    /** Fails every read of the chain, as a busy public RPC does. */
    unreadable: false,
    proof: undefined as EcvrfProof | undefined,
    forbiddenAccount: undefined as string | undefined,
    forbiddenReads: 0,
    decline: false,
    declined: 0,
    waitForSignature: undefined as Promise<void> | undefined,
    waitForBalance: undefined as Promise<void> | undefined,
    signing: undefined as (() => Promise<void>) | undefined,
    /** Methods of the chain that never answer, as on a connection that went silent. */
    silent: new Set<string>(),
    /** Requests so far, by method of the chain or path of the site. */
    asked: {} as Record<string, number>,
    rateLimits: new Map<
      string,
      {
        remaining: number
        retryAfter?: string
        exposeRetryAfter?: boolean
        forMs?: number
        firstAt?: number
      }
    >(),
    balance: 1_000_000_000,
    quoted: [] as bigint[],
  }
  const count = (name: string) => (control.asked[name] = (control.asked[name] ?? 0) + 1)
  if (injectSigner)
    await injectWallet(page, chain.wallet, {
      augment,
      async beforeSign(bytes) {
        if (control.decline) {
          control.declined++
          throw new Error("User rejected the request.")
        }
        await control.signing?.()
        signed.push(bytes)
        await control.waitForSignature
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
    getSlot: () => rpc.getSlot(),
    getBalance: async () => {
      await control.waitForBalance
      return { context: context(), value: control.balance }
    },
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
    sendTransaction: ([raw]) => {
      if (!injectSigner) throw new Error("This fixture stops at the signature request.")
      return rpc.sendRawTransaction(Buffer.from(raw, "base64"))
    },
  }
  await page.route("**/api/v3/**", async (route) => {
    const request = route.request()
    const response = await designRequest(new Request(request.url(), { method: request.method() }))
    if (!response) throw new Error(`Missing index fixture for ${request.url()}`)
    await route.fulfill({ status: response.status, json: await response.json() })
  })
  await page.route("https://solana-devnet.api.onfinality.io/**", (route) =>
    route.fulfill({ status: 503, body: "Second provider unavailable in this fixture" }),
  )
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    count(method)
    if (
      control.forbiddenAccount &&
      ((method === "getMultipleAccounts" && params[0].includes(control.forbiddenAccount)) ||
        (method === "getAccountInfo" && params[0] === control.forbiddenAccount))
    ) {
      control.forbiddenReads++
      return route.fulfill({ status: 503, body: "Account reads are disabled" })
    }
    if (control.silent.has(method)) return
    const limit = control.rateLimits.get(method)
    const now = performance.now()
    if (
      limit &&
      limit.remaining > 0 &&
      (limit.forMs === undefined || now - (limit.firstAt ??= now) < limit.forMs)
    ) {
      limit.remaining--
      return route.fulfill({
        status: 429,
        headers:
          limit.retryAfter === undefined
            ? {}
            : {
                "retry-after": limit.retryAfter,
                ...(limit.exposeRetryAfter !== false && {
                  "access-control-expose-headers": "retry-after",
                }),
              },
        body: "Too many requests",
      })
    }
    if (control.unreadable && method !== "getBalance")
      return route.fulfill({ status: 429, body: "Too many requests" })
    if (!Object.hasOwn(methods, method)) throw new Error(`The chain has no ${method}`)
    try {
      const result = await methods[method]!(params ?? [])
      await route.fulfill({ json: { jsonrpc: "2.0", id, result } })
    } catch (error) {
      if (error instanceof TypeError) return route.abort()
      await route.fulfill({
        json: { jsonrpc: "2.0", id, error: fixtureRpcError(error) },
      })
    }
  })
  // A delivered coin also asks a second provider for the SlotHashes sysvar.
  await page.route(
    (url) => url.hostname === "solana-devnet.api.onfinality.io" && url.pathname === "/public",
    async (route) => {
      const { id, method, params } = route.request().postDataJSON()
      if (method !== "getAccountInfo" || params[0] !== SYSVAR_SLOT_HASHES_PUBKEY.toBase58())
        throw new Error(`Unexpected request to the second block-value provider: ${method}`)
      count("secondBlockProvider")
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { context: context(), value: null } },
      })
    },
  )
  await page.route("**/api/gacha/status", (route) => {
    count("status")
    return route.fulfill({
      status: control.intake === "unavailable" ? 503 : 200,
      json: { state: control.intake },
    })
  })
  await page.route("**/api/gacha/quote", async (route) => {
    count("quote")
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
  await page.route("**/ecvrf-proofs/**", (route) => {
    count("proof")
    if (proofFromWorker) return route.continue()
    const headers = { "cache-control": "no-store", "access-control-allow-origin": "*" }
    return control.proof
      ? route.fulfill({ headers, json: control.proof })
      : route.fulfill({ status: 404, headers })
  })
  return { chain, signed, control }
}
