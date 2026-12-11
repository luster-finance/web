import { mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { type APIRequestContext, expect, test } from "@playwright/test"
import { Keypair } from "@solana/web3.js"

import { injectWallet } from "./wallet.ts"

// One real Demo Collection draw on Solana Devnet through Market (/), with a dedicated test key. It moves one coin out of
// escrow, so it only runs when asked:
//   INVENTORY_KEYPAIR=<test-only key json> [INVENTORY_SIGNER=injected|privy] BASE_URL=http://localhost:5173 bunx playwright test inventory-draw.devnet --project=desktop-chromium
// It records the index before and after (counts and the drawn asset's row), both signatures and the receipt.
test.skip(!process.env.INVENTORY_KEYPAIR, "set INVENTORY_KEYPAIR to draw on Devnet")
const out = process.env.INVENTORY_OUT ?? "shots/inventory-draw"
const api = async (
  request: APIRequestContext,
  path: string,
  init?: Parameters<APIRequestContext["fetch"]>[1],
) => (await request.fetch("/api" + path, init)).json()

test("draws one pre-minted coin and sees the transfer in the index", async ({ page, request }) => {
  test.setTimeout(420_000)
  mkdirSync(out, { recursive: true })
  const key = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(process.env.INVENTORY_KEYPAIR!, "utf8"))),
  )
  await injectWallet(page, key)
  await api(request, "/refresh", { method: "POST" })
  const before = await api(request, "/inventory?limit=50&page=1")
  const before2 = await api(request, "/inventory?limit=50&page=2")
  writeFileSync(
    `${out}/index-before.json`,
    JSON.stringify({ ...before, items: [...before.items, ...before2.items] }, null, 2),
  )

  await page.goto(`/?signer=${process.env.INVENTORY_SIGNER ?? "injected"}`)
  await expect(page.locator(".prize[data-serial]")).toHaveCount(100)
  await page.screenshot({ path: `${out}/01-market-before.png`, fullPage: true })
  await page.getByRole("button", { name: "Sign in to draw" }).click()
  const draw = page.getByRole("button", {
    name: /Draw one coin|Retry the same draw|Continue this draw/,
  })
  await expect(draw).toBeEnabled({ timeout: 30_000 })
  await page.screenshot({ path: `${out}/02-draw-ready.png`, fullPage: true })
  await draw.click()
  const result = page.getByRole("region", { name: "Draw result" })
  await expect(result).toBeVisible({ timeout: 360_000 })
  await expect(result.locator(".checks .ok")).toHaveCount(3, { timeout: 90_000 })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${out}/03-draw-result.png`, fullPage: true })

  const intent = await page.evaluate(
    () =>
      Object.entries(localStorage)
        .filter(([k]) => k.startsWith("luster-inventory:"))
        .map(([, v]) => JSON.parse(v))[0],
  )
  const drawn = intent.draws[0]
  const serial = drawn.serial
  const asset = await api(request, `/assets/${serial}`)
  const tx = await api(request, `/tx/${drawn.settleSig}`)
  const after = await api(request, "/inventory?limit=1")
  writeFileSync(
    `${out}/draw.json`,
    JSON.stringify(
      {
        wallet: key.publicKey.toBase58(),
        drawn,
        indexBeforeAsset: [...before.items, ...before2.items].find(
          (i: { serial: number }) => i.serial === serial,
        ),
        indexAfterAsset: asset.asset,
        history: asset.history,
        settleIndexed: tx,
        countsBefore: before.counts,
        countsAfter: after.counts,
        poolBefore: before.index.pool,
        poolAfter: after.index.pool,
      },
      null,
      2,
    ),
  )
  // The drawn asset itself: in escrow before, owned by the test wallet after. The page may also settle older
  // requests in the queue first, so the collection-wide count only has to drop by at least one.
  expect(
    [...before.items, ...before2.items].find((i: { serial: number }) => i.serial === serial),
  ).toMatchObject({ inEscrow: true, owner: before.pool })
  expect(asset.asset).toMatchObject({ owner: key.publicKey.toBase58(), inEscrow: false })
  expect(after.counts.inEscrow).toBeLessThanOrEqual(before.counts.inEscrow - 1)

  // The coin's old page address opens its sheet on Market, with the new owner from the index.
  await page.goto(
    `/coins/${String(serial).padStart(2, "0")}?signer=${process.env.INVENTORY_SIGNER ?? "injected"}`,
  )
  await expect(page.getByRole("dialog").getByText(/^Held by|^Yours$/)).toBeVisible()
  await page.screenshot({ path: `${out}/04-coin-after.png`, fullPage: true })
})
