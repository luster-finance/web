import { BN, BorshAccountsCoder, type Idl } from "@anchor-lang/core"
import { expect, test } from "@playwright/test"
import { Keypair, PublicKey } from "@solana/web3.js"
import bs58 from "bs58"

import { clusters } from "../src/catalog"
import idl from "../src/contracts/idl/inventory_draw.json" with { type: "json" }
import {
  assetAddress,
  digest,
  inventoryProgram,
  oraoProgram,
  poolAddress,
  receiptAddress,
} from "../src/contracts/inventory-draw"
import { CORE_PROGRAM } from "../worker/v3/decode"
import { injectWallet } from "./wallet"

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
  const wireAccount = (data: Buffer, owner: string) => ({
    data: [data.toString("base64"), "base64"],
    owner,
    lamports: 1,
    executable: false,
    rentEpoch: 0,
    space: data.length,
  })
  const accounts = new Map([
    [receipt.toBase58(), wireAccount(receiptBytes, inventoryProgram.toBase58())],
    [randomness.toBase58(), wireAccount(oracle, oraoProgram.toBase58())],
    [assetAddress(serial).toBase58(), wireAccount(coin, CORE_PROGRAM)],
  ])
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
  await page.goto(
    "/?signer=injected&review=pack-measure&preview=reveal&tier=grail&serial=55&lang=en",
  )
  const opening = page.getByRole("dialog", { name: "Open your pack" })
  const result = page.getByRole("region", { name: "Draw result" })
  try {
    await expect(page.locator("#m-action button")).toBeEnabled()
    await expect(opening).toHaveCount(0)
    await expect(page.getByText("Design review · Simulated")).toHaveCount(0)
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(opening).toHaveAttribute("data-opening-id", receipt.toBase58())
    await expect(opening).not.toHaveAttribute("data-tier", /./)
    await expect(result).toHaveCount(0)
    await expect(page.getByRole("region", { name: "スワイプのフレーム計測" })).toHaveCount(0)
    await opening.getByRole("button", { name: "Skip", exact: true }).click()
    await expect(opening.getByRole("status")).toContainText("Checking your result")
  } finally {
    held.resolve()
  }
  await expect(result).toHaveAttribute("data-tier", "rare")
  await expect(result.getByRole("img")).toHaveAttribute("src", /\/laureate\.webp$/)
  await expect(result.getByRole("heading")).toBeFocused()
  await result.getByText("Proof", { exact: true }).click()
  await expect(result).toContainText("Selection replayed from ORAO: #15")
  await expect(result.getByText("Receipt", { exact: true }).locator("+ dd a")).toHaveAttribute(
    "href",
    new RegExp(receipt.toBase58()),
  )
  expect(methods.filter((method) => /sign|send/i.test(method))).toEqual([])
  expect(signAttempts).toBe(0)
})
