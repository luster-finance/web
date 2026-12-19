import { BN, BorshAccountsCoder, type Idl } from "@anchor-lang/core"
import { Key, baseUpdateAuthority } from "@metaplex-foundation/mpl-core"
import { getAssetV1AccountDataSerializer } from "@metaplex-foundation/mpl-core/dist/src/generated/types/assetV1AccountData.js"
import { publicKey } from "@metaplex-foundation/umi"
import { expect, test } from "@playwright/test"
import { Keypair, PublicKey, Transaction } from "@solana/web3.js"
import bs58 from "bs58"

import { clusters } from "../src/catalog"
import {
  nativeMint,
  paidConfigAddress,
  paidDrawAddresses,
  paidInventoryAddress,
  programId as paidProgram,
} from "../src/contracts/coin-nft"
import paidIdl from "../src/contracts/idl/coin_draw.json" with { type: "json" }
import idl from "../src/contracts/idl/inventory_draw.json" with { type: "json" }
import {
  assetAddress,
  digest,
  inventoryProgram,
  oracleNetwork,
  oraoProgram,
  poolAddress,
  receiptAddress,
} from "../src/contracts/inventory-draw"
import { config as payConfig } from "../worker/index"
import { quote } from "../worker/quote"
import { CORE_PROGRAM } from "../worker/v3/decode"
import { injectWallet } from "./wallet"

const wireAccount = (data: Uint8Array, owner: string) => ({
  data: [Buffer.from(data).toString("base64"), "base64"],
  owner,
  lamports: 1,
  executable: false,
  rentEpoch: 0,
  space: data.length,
})

async function inventoryWinner(buyer: PublicKey, requestId: Uint8Array) {
  const receipt = receiptAddress(buyer, requestId)
  const randomness = new PublicKey(Buffer.alloc(32, 6))
  const seed = Buffer.alloc(32, 7)
  const serial = 15
  const receiptBytes = await new BorshAccountsCoder(idl as unknown as Idl).encode("Receipt", {
    buyer,
    request_id: [...requestId],
    sequence: 0,
    seed: [...seed],
    root: Array.from({ length: 32 }, () => 0),
    randomness,
    before: new BN(1 << (serial - 1)),
    serial,
    payment_mint: PublicKey.default,
    amount: new BN(0),
  })
  const oracle = Buffer.concat([
    digest("account:RandomnessV2").subarray(0, 8),
    Buffer.from([1]),
    buyer.toBuffer(),
    seed,
    Buffer.alloc(64, 9),
  ])
  const coin = Buffer.concat([Buffer.from([1]), buyer.toBuffer(), Buffer.alloc(41)])
  return {
    receipt,
    accounts: new Map([
      [receipt.toBase58(), wireAccount(receiptBytes, inventoryProgram.toBase58())],
      [randomness.toBase58(), wireAccount(oracle, oraoProgram.toBase58())],
      [assetAddress(serial).toBase58(), wireAccount(coin, CORE_PROGRAM)],
    ]),
  }
}

test("production ignores review selectors and opens only the verified receipt returned by RPC", async ({
  page,
  request,
}) => {
  expect((await request.get("/design-review")).status()).toBe(404)
  expect(
    (await request.post("/api/design-rpc", { data: { method: "getGenesisHash" } })).status(),
  ).toBe(404)
  const key = Keypair.generate()
  const buyer = key.publicKey
  const requestId = Buffer.alloc(16, 4)
  const { receipt, accounts } = await inventoryWinner(buyer, requestId)
  const methods: string[] = []
  let signAttempts = 0
  await injectWallet(page, key, {
    beforeSign: () => {
      signAttempts++
      throw new Error("This test wallet cannot sign")
    },
  })
  const storeKey = `luster-v3:${poolAddress.toBase58()}:${buyer.toBase58()}`
  await page.addInitScript(
    ({ name, intent }) => {
      localStorage.setItem(name, JSON.stringify({ draws: [], intent }))
    },
    {
      name: storeKey,
      intent: {
        requestId: requestId.toString("hex"),
        requestSig: bs58.encode(Buffer.alloc(64, 5)),
      },
    },
  )
  const held = Promise.withResolvers<void>()
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { method, params, id } = route.request().postDataJSON() as {
      id: string
      method: string
      params?: string[]
    }
    methods.push(method)
    const headers = { "access-control-allow-origin": "*" }
    const reply = (value: unknown) =>
      route.fulfill({ json: { jsonrpc: "2.0", id, result: value }, headers })
    if (method === "getGenesisHash") return reply(clusters.devnet.genesisHash)
    const context = { slot: 1 }
    if (method === "getBalance") return reply({ context, value: 100_000_000 })
    if (method === "getAccountInfo") {
      if (params?.[0] === receipt.toBase58()) await held.promise
      return reply({ context, value: accounts.get(params?.[0] ?? "") ?? null })
    }
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: "Test only permits read methods" },
      },
      headers,
    })
  })
  await page.context().addCookies([
    {
      name: "review",
      value: "pack-grail",
      url: new URL("/", test.info().project.use.baseURL).origin,
    },
  ])
  await page.setExtraHTTPHeaders({ "x-luster-review": "pack-grail", "x-luster-result": "55" })
  let left = 100
  let answer = Promise.resolve()
  await page.route("**/api/v3/inventory?*", async (route) => {
    await answer
    const availableSerials = Array.from({ length: left }, (_, index) => index + 1)
    await route.fulfill({
      json: {
        index: { indexedAt: 1, pool: { pending: 0, availableSerials } },
        counts: { inEscrow: left },
      },
    })
  })
  await page.goto(
    "/?signer=injected&review=pack-measure&preview=reveal&tier=grail&serial=55&lang=en",
  )
  await expect(page.locator("#m-left")).toHaveText("100/100")
  const opening = page.getByRole("dialog", { name: "Open your pack" })
  const result = page.getByRole("region", { name: "Draw result" })
  try {
    await expect(page.locator("#m-action button")).toBeEnabled()
    await expect(opening).toHaveCount(0)
    await expect(page.getByText("Design review · Simulated")).toHaveCount(0)
    await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
    await expect(opening).toHaveAttribute("data-opening-id", receipt.toBase58())
    await expect(opening).not.toHaveAttribute("data-tier", /./)
    await expect(result).toHaveCount(0)
    await expect(page.getByRole("region", { name: "スワイプのフレーム計測" })).toHaveCount(0)
    await opening.getByRole("button", { name: "Skip", exact: true }).click()
    await expect(opening.getByRole("status")).toContainText("Checking your result")
  } finally {
    held.resolve()
  }
  const indexed = Promise.withResolvers<void>()
  answer = indexed.promise
  await expect(result).toHaveAttribute("data-tier", "rare")
  await expect(result.getByRole("img")).toHaveAttribute("src", /\/laureate\.webp$/)
  await expect(page.getByRole("dialog").filter({ has: result }).getByRole("heading")).toBeFocused()
  await result.getByText("Proof", { exact: true }).click()
  await expect(result).toContainText("Selection replayed from ORAO: #15")
  await expect(result.getByText("Receipt", { exact: true }).locator("+ dd a")).toHaveAttribute(
    "href",
    new RegExp(receipt.toBase58()),
  )
  expect(methods.filter((method) => /sign|send/i.test(method))).toEqual([])
  expect(signAttempts).toBe(0)

  // The confirmed draw took a coin, so no page may show the count from before it.
  await page.keyboard.press("Escape")
  await expect(result).toBeHidden()
  await page.locator('#main-navigation a[data-locale-path="/market"]').click()
  await expect(page).toHaveURL(/\/market\?/)
  await expect(page.locator('.market-catalog button[data-filter="pool"]')).toBeEnabled()
  await expect(page.locator("#market-left")).toHaveText("—")
  left = 99
  indexed.resolve()
  await expect(page.locator("#market-left")).toHaveText("99 of 100 coins left")
})

test("a persistent draw Retry cannot replace an intent completed through the main button", async ({
  page,
}) => {
  const key = Keypair.generate()
  const buyer = key.publicKey
  const requestId = Buffer.alloc(16, 11)
  const { receipt, accounts } = await inventoryWinner(buyer, requestId)
  const storeKey = `luster-v3:${poolAddress.toBase58()}:${buyer.toBase58()}`
  const saved = () =>
    page.evaluate(
      (name) => JSON.parse(localStorage.getItem(name) ?? "{}").intent?.requestId,
      storeKey,
    )
  const methods: string[] = []
  const receiptFailures: string[] = []
  let hasReceipt = false
  let genesisUnavailable = false
  let signAttempts = 0
  await injectWallet(page, key, {
    beforeSign: () => {
      signAttempts++
      throw new Error("This test wallet cannot sign")
    },
  })
  await page.addInitScript(
    ({ name, requestId, requestSig }) => {
      const intent = new URLSearchParams(location.search).has("pending")
        ? { requestId, requestSig }
        : { requestId }
      localStorage.setItem(name, JSON.stringify({ draws: [], intent }))
    },
    {
      name: storeKey,
      requestId: requestId.toString("hex"),
      requestSig: bs58.encode(Buffer.alloc(64, 12)),
    },
  )
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON() as {
      id: string
      method: string
      params?: string[]
    }
    methods.push(method)
    const context = { slot: 1 }
    const reply = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } })
    if (method === "getGenesisHash" && !genesisUnavailable)
      return reply(clusters.devnet.genesisHash)
    if (method === "getBalance") return reply({ context, value: 1_000_000_000 })
    if (method === "getAccountInfo") {
      const address = params?.[0] ?? ""
      if (hasReceipt) return reply({ context, value: accounts.get(address) ?? null })
      receiptFailures.push(address)
    }
    return route.fulfill({
      json: { jsonrpc: "2.0", id, error: { code: -32601, message: "Test RPC unavailable" } },
    })
  })

  await page.goto("/?signer=injected&lang=en")
  await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
  const draw = page.locator("#m-action").getByRole("button", { name: "Retry the same draw" })
  const retry = page.locator(".operation-toast").getByRole("button", { name: "Retry" })
  await draw.click()
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(retry).toBeVisible()
  expect(receiptFailures).toEqual([receipt.toBase58(), receipt.toBase58()])
  expect(await saved()).toBe(requestId.toString("hex"))

  hasReceipt = true
  await draw.click()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible()
  await page.getByRole("dialog").filter({ has: result }).locator(".sheet-close").click()
  await expect(result).toBeHidden()
  expect(await saved()).toBeUndefined()
  const started = methods.filter((method) => method === "getGenesisHash").length
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(page.locator("#m-action").getByRole("button", { name: "Draw now" })).toBeEnabled({
    timeout: 3000,
  })
  expect(methods.filter((method) => method === "getGenesisHash")).toHaveLength(started)
  expect(await saved()).toBeUndefined()

  genesisUnavailable = true
  await page.goto("/?signer=injected&lang=en&pending=1")
  await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
  await page.locator("#m-action").getByRole("button", { name: "Continue this draw" }).click()
  const alert = page.locator(".operation-toast").getByRole("alert")
  await expect(alert).toHaveText("We couldn’t confirm the result. Check Profile.")
  await expect(retry).toHaveCount(0)
  expect(await saved()).toBe(requestId.toString("hex"))
  expect(methods.filter((method) => /sign|send/i.test(method))).toEqual([])
  expect(signAttempts).toBe(0)
})

for (const action of ["Approve", "Cancel"]) {
  test(`expired V3 request makes the wallet reachable and preserves its ID on ${action}`, async ({
    page,
  }) => {
    const key = Keypair.generate()
    const buyer = key.publicKey
    const requestId = Buffer.alloc(16, 7)
    const { receipt, accounts } = await inventoryWinner(buyer, requestId)
    const id = receipt.toBase58()
    const storeKey = `luster-v3:${poolAddress.toBase58()}:${buyer.toBase58()}`
    await page.addInitScript(
      ({ storeKey, intent }) =>
        localStorage.setItem(storeKey, JSON.stringify({ draws: [], intent })),
      {
        storeKey,
        intent: {
          requestId: requestId.toString("hex"),
          requestSig: bs58.encode(Buffer.alloc(64, 8)),
          requestExpiry: 1,
        },
      },
    )
    let requested: Transaction | undefined
    await injectWallet(page, key, {
      beforeSign: async (bytes) => {
        requested = Transaction.from(bytes)
        const accepted = await page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const wallet = document.createElement("div")
              wallet.setAttribute("role", "dialog")
              wallet.setAttribute("aria-label", "Test wallet signature")
              wallet.style.cssText =
                "position:fixed;inset:30% 30% auto;z-index:2147483647;background:white;padding:24px"
              for (const label of ["Approve", "Cancel"]) {
                const button = document.createElement("button")
                button.textContent = label
                button.onclick = () => {
                  wallet.remove()
                  resolve(label === "Approve")
                }
                wallet.append(button)
              }
              document.body.append(wallet)
            }),
        )
        if (!accepted) throw new Error("User rejected the request")
      },
    })
    const pool = await new BorshAccountsCoder(idl as unknown as Idl).encode("Pool", {
      admin: buyer,
      seeded: 100,
      settled: 0,
      root: Array(32).fill(0),
      available: new BN(1 << 14),
      queue: [],
    })
    const allowExpiry = Promise.withResolvers<void>()
    const allowReceipt = Promise.withResolvers<void>()
    const broadcasts: Transaction[] = []
    await page.route(clusters.devnet.rpc + "**", async (route) => {
      const {
        id: rpcId,
        method,
        params,
      } = route.request().postDataJSON() as { id: string; method: string; params?: string[] }
      const reply = (result: unknown) =>
        route.fulfill({ json: { jsonrpc: "2.0", id: rpcId, result } })
      const context = { slot: 2 }
      if (method === "getGenesisHash") return reply(clusters.devnet.genesisHash)
      if (method === "getBalance") return reply({ context, value: 1_000_000_000 })
      if (method === "getSignatureStatuses") return reply({ context, value: [null] })
      if (method === "getBlockHeight") {
        await allowExpiry.promise
        return reply(2)
      }
      if (method === "getLatestBlockhash")
        return reply({
          context,
          value: { blockhash: poolAddress.toBase58(), lastValidBlockHeight: 10 },
        })
      if (method === "sendTransaction") {
        const tx = Transaction.from(Buffer.from(params![0]!, "base64"))
        broadcasts.push(tx)
        return reply(bs58.encode(tx.signature!))
      }
      const address = params?.[0]
      if (method === "getAccountInfo") {
        if (address === poolAddress.toBase58())
          return reply({ context, value: wireAccount(pool, inventoryProgram.toBase58()) })
        if (address === oracleNetwork.toBase58())
          return reply({ context, value: wireAccount(Buffer.alloc(72), oraoProgram.toBase58()) })
        if (address === id && broadcasts.length) await allowReceipt.promise
        return reply({
          context,
          value: broadcasts.length ? (accounts.get(address ?? "") ?? null) : null,
        })
      }
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32601, message: "Unstubbed test RPC method" },
        },
      })
    })
    const opening = page.getByRole("dialog", { name: "Open your pack" })
    const result = page.getByRole("region", { name: "Draw result" })
    const wallet = page.getByRole("dialog", { name: "Test wallet signature" })
    try {
      await page.goto("/?signer=injected&lang=en")
      await page.getByRole("button", { name: "SIGN IN", exact: true }).click()
      await expect(opening).toHaveAttribute("data-opening-id", id, { timeout: 5000 })
      await opening.getByRole("button", { name: "Skip" }).click()
      await expect(opening.getByRole("status")).toHaveText("Checking your result…")
      allowExpiry.resolve()
      await expect(wallet).toBeVisible({ timeout: 5000 })
      await expect(opening).toHaveCount(0, { timeout: 1000 })
      expect(requested?.instructions.at(-1)?.data.subarray(8, 24)).toEqual(requestId)
      expect(
        requested?.instructions.at(-1)?.keys.some(({ pubkey }) => pubkey.equals(receipt)),
      ).toBe(true)
      expect(broadcasts).toHaveLength(0)
      await wallet.getByRole("button", { name: action }).click()
      if (action === "Approve") {
        await expect(opening).toHaveAttribute("data-opening-id", id)
        await expect(opening.getByRole("status")).toHaveText("Checking your result…")
        await expect.poll(() => broadcasts.length).toBe(1)
        expect(broadcasts[0]!.serializeMessage()).toEqual(requested!.serializeMessage())
        allowReceipt.resolve()
        await expect(
          page.getByRole("dialog").filter({ has: result }).getByRole("heading"),
        ).toBeFocused()
        await result.getByText("Proof", { exact: true }).click()
        await expect(
          result.getByText("Receipt", { exact: true }).locator("+ dd a"),
        ).toHaveAttribute("href", new RegExp(id))
      } else {
        await expect(opening).toHaveCount(0)
        await expect(page.locator("#m-action .notice")).toContainText(
          /cancelled|canceled|rejected/i,
        )
        await expect(result).toHaveCount(0)
        const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), storeKey)
        expect(saved.intent.requestId).toBe(requestId.toString("hex"))
        expect(saved.intent.requestSig).toBeUndefined()
        expect(broadcasts).toHaveLength(0)
      }
    } finally {
      allowExpiry.resolve()
      allowReceipt.resolve()
    }
  })
}

for (const entry of ["Connect", "Retry"]) {
  test(`V2 ${entry} opens a stored receipt with no additional wallet signature or broadcast`, async ({
    page,
  }) => {
    const key = Keypair.generate()
    const buyer = key.publicKey
    const requestId = Buffer.alloc(16, 9)
    const id = requestId.toString("hex")
    const { receipt, asset } = paidDrawAddresses(buyer, requestId)
    const sig = bs58.encode(Buffer.alloc(64, 7))
    const serial = 3
    const title = "Luster Demo Coin V2 Paid #03"
    const codec = new BorshAccountsCoder(paidIdl as unknown as Idl)
    const encode = async (label: string, sample: Record<string, unknown>) =>
      wireAccount(await codec.encode(label, sample), paidProgram.toBase58())
    const accounts = {
      config: await encode("PaidConfig", { admin: buyer, quote_signer: buyer, treasury: buyer }),
      inventory: await encode("Inventory", { available: 1 }),
      receipt: await encode("PaidReceipt", {
        buyer,
        request_id: [...requestId],
        asset,
        serial,
        payment_mint: nativeMint,
        amount: new BN(10_000_000),
      }),
      coin: wireAccount(
        getAssetV1AccountDataSerializer().serialize({
          key: Key.AssetV1,
          owner: publicKey(buyer.toBase58()),
          updateAuthority: baseUpdateAuthority("Address", [
            publicKey(paidInventoryAddress.toBase58()),
          ]),
          name: title,
          uri:
            "data:application/json;base64," +
            Buffer.from(
              JSON.stringify({
                name: title,
                attributes: [{ trait_type: "Serial", value: serial }],
              }),
            ).toString("base64"),
          seq: null,
        }),
        CORE_PROGRAM,
      ),
    }
    const storeKey = `luster-paid-ticket:devnet:${paidProgram.toBase58()}:${buyer.toBase58()}`
    await page.addInitScript(
      ({ storeKey, intent }) =>
        localStorage.setItem(storeKey, JSON.stringify({ draws: {}, intent })),
      {
        storeKey,
        intent: { requestId: id, sig, token: "sol", ticketJpy: 500 },
      },
    )
    let attempts = 0
    await injectWallet(page, key, {
      beforeSign: () => {
        attempts++
        throw new Error("The recovery test wallet cannot sign")
      },
    })
    const quoteEnv = { COINGECKO_PLAN: "mock", TICKET_PRICE_JPY: "500" }
    await page.route("**/api/pay/config", (route) =>
      route.fulfill({
        json: {
          ...payConfig(quoteEnv),
          problems: [],
          signer: buyer.toBase58(),
          recipient: buyer.toBase58(),
          programId: paidProgram.toBase58(),
        },
      }),
    )
    const price = await quote(quoteEnv, { token: "sol", cluster: "devnet" })
    await page.route("**/api/pay/quote", (route) => route.fulfill({ json: price }))
    let hasReceipt = entry === "Connect"
    const methods: string[] = []
    const reads: string[][] = []
    await page.route(clusters.devnet.rpc + "**", async (route) => {
      const {
        id: rpcId,
        method,
        params,
      } = route.request().postDataJSON() as { id: string; method: string; params?: unknown[] }
      methods.push(method)
      const reply = (result: unknown) =>
        route.fulfill({ json: { jsonrpc: "2.0", id: rpcId, result } })
      const context = { slot: 2 }
      if (method === "getGenesisHash") return reply(clusters.devnet.genesisHash)
      if (method === "getBalance") return reply({ context, value: 1_000_000_000 })
      if (method === "getProgramAccounts") return reply([])
      if (method === "getAccountInfo") {
        const addr = params?.[0]
        const value =
          addr === paidConfigAddress.toBase58()
            ? accounts.config
            : addr === paidInventoryAddress.toBase58()
              ? accounts.inventory
              : null
        return reply({ context, value })
      }
      if (method === "getMultipleAccounts") {
        reads.push(params![0] as string[])
        return reply({
          context,
          value: hasReceipt ? [accounts.receipt, accounts.coin] : [null, null],
        })
      }
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32601, message: "Unstubbed test RPC method" },
        },
      })
    })
    await page.goto("/?pay=1&lang=en")
    await page.getByRole("button", { name: "Connect wallet", exact: true }).click()
    if (entry === "Retry") {
      const retry = page.getByRole("button", { name: "Check payment status" })
      await expect(retry).toBeEnabled()
      hasReceipt = true
      await retry.click()
    }
    const opening = page.getByRole("dialog", { name: "Open your pack" })
    const result = page.getByRole("dialog", { name: "Your coin" })
    await expect(opening).toHaveAttribute("data-opening-id", id, { timeout: 4000 })
    await expect(opening).not.toHaveAttribute("data-tier", /./)
    await opening.getByRole("button", { name: "Skip" }).click()
    await expect(result.getByRole("heading", { name: title })).toBeFocused()
    await expect(result.getByText("Receipt", { exact: true }).locator("+ dd a")).toHaveAttribute(
      "href",
      new RegExp(receipt.toBase58()),
    )
    await expect(result.getByRole("link", { name: /View payment and draw/ })).toHaveAttribute(
      "href",
      new RegExp(sig),
    )
    expect(reads).toEqual(
      Array.from({ length: entry === "Retry" ? 2 : 1 }, () => [
        receipt.toBase58(),
        asset.toBase58(),
      ]),
    )
    expect(attempts).toBe(0)
    expect(methods.filter((method) => /sign|send/i.test(method))).toEqual([])
  })
}
