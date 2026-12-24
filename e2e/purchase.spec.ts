// The built site with a wallet, a chain and a quote service the test controls. The page, the SDK and the saved
// record are the real ones, so this follows a purchase the way a buyer does.
import { expect, test, type Page, type Request, type Route } from "@playwright/test"
import { ComputeBudgetProgram, SYSVAR_SLOT_HASHES_PUBKEY } from "@solana/web3.js"

import { balanceForDraw } from "../src/edition/draw-balance"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { assertWalletLamports, testChain } from "../tests/purchase-fixture"
import { price, RENT_PER_BYTE, serve } from "./draw-chain"
import { savedPurchase, savePurchases } from "./saved-purchase"

const action = (page: Page) => page.locator("#m-action")
const button = (page: Page) => action(page).getByRole("button")
const toast = (page: Page) => page.locator(".operation-toast")
const transaction = (page: Page) => toast(page).getByRole("link", { name: "Transaction" })
const pack = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })

/** Presses at once. The page also reads on its own, and may already have the answer the press would bring. */
const press = (page: Page) => button(page).dispatchEvent("click")

async function connect(page: Page) {
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

async function closeWaitingPack(page: Page) {
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await page.clock.fastForward(10_100)
  await pack(page).getByRole("button", { name: "Close", exact: true }).click()
  await expect(pack(page)).toHaveCount(0)
}

test("a closed pack does not repeat arrival reads when its result is opened", async ({ page }) => {
  const { chain, control, signed } = await serve(page)
  let refreshed = 0
  let proofReads = 0
  let purchaseSlot = 0
  const respond = async (route: Route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getAccountInfo" || params?.[0] !== SYSVAR_SLOT_HASHES_PUBKEY.toBase58())
      return route.fallback()
    proofReads++
    const account = Buffer.alloc(8 + 512 * 40)
    account.writeBigUInt64LE(1n, 0)
    account.writeBigUInt64LE(BigInt(purchaseSlot), 8)
    account.fill(6, 16, 48)
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          context: { slot: chain.slot() },
          value: {
            owner: "Sysvar1111111111111111111111111111111111111",
            data: [account.toString("base64"), "base64"],
            executable: false,
            lamports: 1,
            rentEpoch: 0,
          },
        },
      },
    })
  }
  await page.route("https://api.devnet.solana.com/**", respond)
  await page.route("https://solana-devnet.api.onfinality.io/**", respond)
  await page.route("**/api/v3/refresh?force=1", (route) => {
    refreshed++
    return route.fulfill({ json: { result: { skipped: false } } })
  })
  await page.clock.install()
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  purchaseSlot = chain.slot()
  await closeWaitingPack(page)
  const before = control.asked.getBalance!
  await chain.settle()
  const see = toast(page).getByRole("button", { name: "See it" })
  await expect(see).toBeVisible()
  await expect
    .poll(() => [refreshed, proofReads, control.asked.getBalance! - before])
    .toEqual([1, 2, 1])
  await see.click()
  await expect(page.locator(".result-card")).toBeVisible()
  expect([refreshed, proofReads, control.asked.getBalance! - before]).toEqual([1, 2, 1])
  expect(signed).toHaveLength(1)
})

test("an older tab cannot reopen the coin already shown in another tab", async ({
  page,
  context,
}) => {
  const { chain, signed } = await serve(page)
  await page.clock.install()
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await closeWaitingPack(page)
  await chain.settle()
  const see = toast(page).getByRole("button", { name: "See it" })
  await expect(see).toBeVisible()

  const other = await context.newPage()
  const following = await serve(other, chain)
  await connect(other)
  await pack(other).getByRole("button", { name: "Skip" }).click()
  await expect(other.locator(".result-card")).toBeVisible()
  await expect
    .poll(() =>
      other.evaluate(() =>
        Object.entries(localStorage).some(
          ([key, value]) => key.startsWith("luster-draw:") && JSON.parse(value).open,
        ),
      ),
    )
    .toBe(false)
  expect(following.signed).toHaveLength(0)
  await other.close()

  await see.click()
  await expect(pack(page)).toHaveCount(0)
  await expect(page.locator(".result-card")).toHaveCount(0)
  expect(signed).toHaveLength(1)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(2)
  expect(signed).toHaveLength(2)
})

for (const failure of [
  "constructor",
  "reject",
  "pending",
  "refused device",
  "pending device",
] as const) {
  test(`one purchase finishes when audio fails at ${failure}`, async ({ page }) => {
    const { chain, signed, control } = await serve(page)
    const errors: string[] = []
    const requests: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("request", (request) => {
      if (/recorded[^/]*\.m4a/.test(request.url())) requests.push(request.url())
    })
    await page.addInitScript((mode) => {
      const Audio = window.AudioContext
      const session = { type: "auto" }
      const fetch = window.fetch.bind(window)
      Object.defineProperty(window, "fetch", {
        value(resource: RequestInfo | URL, init?: RequestInit) {
          const url = resource instanceof Request ? resource.url : String(resource)
          if (/recorded[^/]*\.m4a/.test(url)) {
            const pack = document.querySelector("dialog.pack-opening[open]")
            if (!pack) document.documentElement.dataset.testEarlyRecording = "yes"
          }
          return fetch(resource, init)
        },
      })
      Object.defineProperty(navigator, "audioSession", { value: session })
      window.AudioContext = class extends Audio {
        constructor(options?: AudioContextOptions) {
          const { dataset } = document.documentElement
          dataset.testAudio = navigator.userActivation.isActive ? "click" : "late"
          dataset.testSession = session.type
          if (mode === "constructor") throw new Error("Audio device unavailable")
          super(options)
        }

        override get state(): AudioContextState {
          return mode.endsWith("device") ? super.state : "suspended"
        }

        setSinkId() {
          if (mode === "refused device") return Promise.reject(new Error("No device"))
          return mode === "pending device" ? new Promise<void>(() => {}) : Promise.resolve()
        }

        override resume() {
          document.documentElement.dataset.testResumed = "yes"
          if (mode.endsWith("device")) return super.resume()
          if (mode === "reject") return Promise.reject(new Error("Audio resume refused"))
          return new Promise<void>(() => {})
        }
      }
    }, failure)
    await connect(page)
    expect(requests).toHaveLength(0)
    await button(page).click()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
    await expect(page.locator("html")).toHaveAttribute("data-test-audio", "click")
    await expect(page.locator("html")).toHaveAttribute("data-test-session", "ambient")
    // Chrome may start a context that the click creates before anyone resumes it.
    if (failure === "reject" || failure === "pending")
      await expect(page.locator("html")).toHaveAttribute("data-test-resumed", "yes")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(signed).toHaveLength(1)
    expect(chain.calls.sent).toBe(1)
    expect(requests).toHaveLength(0)

    await chain.settle()
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toHaveAttribute("data-phase", "idle")
    await pack.getByRole("button", { name: "Open the pack", exact: true }).press("Enter")
    await expect(page.locator(".result-card")).toBeVisible()
    await expect(page.locator("html")).not.toHaveAttribute("data-test-early-recording", "yes")
    // While the device is still on its way, the pack opens without the recording.
    if (failure !== "constructor" && failure !== "pending device") expect(requests).toHaveLength(1)
    expect(signed).toHaveLength(1)
    expect(chain.calls.sent).toBe(1)
    expect(errors).toEqual([])
  })
}

test("one wallet approval with added instructions sends a purchase", async ({ page }) => {
  const { chain, signed, control } = await serve(page, undefined, {
    augment(tx) {
      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }))
      tx.add(assertWalletLamports(tx.feePayer!))
    },
  })
  await connect(page)
  await button(page).click()
  await expect(button(page)).toHaveText("Drawing your coin…")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

test("one approval buys one coin, for the price on the page", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  await expect(page.locator("#m-price")).toHaveText(sol(price))
  await expect(action(page).locator(".network-cost dd")).toHaveText(
    aboutSol((381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_002),
  )
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)

  // The buyer leaves while the draw runs. The next visit follows the same purchase.
  await page.reload()
  await page.locator(".account button").click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  await chain.settle()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks .ok").first()).toHaveText(
    /Draw calculation verified with Luster’s proof/,
  )
  await expect(result).toContainText("1/100")
  expect(signed).toHaveLength(1)
  await page.keyboard.press("Escape")
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.locator("#p-pulls .rows li")).toHaveCount(1)
})

test("a silent wallet returns focus and a late approval cannot start a second purchase", async ({
  page,
}) => {
  const { chain, signed, control } = await serve(page)
  await page.clock.install()
  await connect(page)
  const first = Promise.withResolvers<void>()
  control.waitForSignature = first.promise
  try {
    await button(page).click()
    await expect.poll(() => signed.length).toBe(1)
    await page.clock.fastForward(91_000)
    await expect(button(page)).toHaveText("Draw now")
    await expect(button(page)).toBeFocused()
    await expect(toast(page)).toContainText("Your wallet didn’t respond")
    await expect(page.locator("dialog.pack-opening")).toHaveCount(0)
    expect(chain.calls.sent).toBe(0)

    control.waitForSignature = undefined
    await button(page).click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    first.resolve()
    await chain.settle()
    await expect(page.getByRole("dialog", { name: "Open your pack" })).toBeVisible()
    expect(signed).toHaveLength(2)
    expect(chain.calls.sent).toBe(1)
  } finally {
    first.resolve()
  }
})

for (const change of ["sold out", "unreadable"] as const) {
  test(`the wallet timeout never offers another draw when the pool became ${change}`, async ({
    page,
  }) => {
    const { chain, signed, control } = await serve(page)
    await page.clock.install()
    await connect(page)
    const reply = Promise.withResolvers<void>()
    control.waitForSignature = reply.promise
    try {
      await button(page).click()
      await expect.poll(() => signed.length).toBe(1)
      if (change === "sold out") await chain.set({ stock: 0n })
      else control.unreadable = true
      await page.clock.fastForward(91_000)
      const detail = toast(page).locator(".toast-detail")
      await expect(detail).toHaveText("Your wallet didn’t respond, so we stopped the purchase.")
      await page.clock.runFor(10_000)
      await expect(action(page)).toHaveAttribute(
        "data-purchase-step",
        change === "sold out" ? "soldOut" : "unreadable",
      )
      await expect(detail).not.toContainText("You can draw again.")
      expect(chain.calls.sent).toBe(0)
    } finally {
      reply.resolve()
    }
  })
}

test("reloading before opening the pack presents the same purchased coin", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await chain.settle()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  const id = await pack.getAttribute("data-opening-id")
  await page.reload()
  await page.locator(".account button").click()
  await expect(pack).toHaveAttribute("data-opening-id", id!)
  await pack.getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

for (const kind of ["matched", "mismatched"] as const) {
  test(`shows the saved ${kind} block proof in the first result card after reload`, async ({
    page,
  }) => {
    const { chain, signed } = await serve(page)
    const buyer = chain.buyer.toBase58()
    const saved = savedPurchase(buyer, {
      check: kind === "matched" ? { kind } : { kind, value: null },
    })
    await savePurchases(page, buyer, [saved], {
      requestId: "0".repeat(32),
      ticket: saved.ticket,
      signature: saved.signature,
      lastValidBlockHeight: 300,
      paid: price,
    })
    const checks: string[] = []
    await page.route("https://solana-devnet.api.onfinality.io/**", (route) => {
      checks.push(route.request().url())
      return route.abort()
    })
    await connect(page)
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await pack.getByRole("button", { name: "Skip" }).click()
    const card = page.locator(".result-card")
    if (kind === "matched") await card.getByText("Proof", { exact: true }).click()
    await expect(card).toContainText(
      kind === "matched"
        ? "Block value matches 2 network providers"
        : "Block value doesn’t match. This result can’t be confirmed.",
    )
    expect(checks).toEqual([])
    expect(signed).toHaveLength(0)
  })
}

test("viewing the saved result in Pulls clears a pack that could not show it", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await chain.settle()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  await pack.evaluate((dialog) => dialog.remove())

  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await page.locator("#p-pulls .rows li").getByRole("button").click()
  await expect(page.locator(".result-card")).toBeVisible()

  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
  await expect(pack).toHaveCount(0)
  const open = await page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith("luster-draw:"))
      .some(([, value]) => JSON.parse(value).open),
  )
  expect(open).toBe(false)
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

for (const oldAnswer of ["times out", "arrives late"] as const) {
  test(`the purchase keeps the new pool count when the old read ${oldAnswer}`, async ({ page }) => {
    const { chain, signed } = await serve(page)
    const started = Promise.withResolvers<Request>()
    const finishOld = Promise.withResolvers<void>()
    const pool = (availableSerials: number[], running: boolean) => ({
      index: {
        indexedAt: Date.now(),
        running,
        pool: { seeded: 100, pending: 0, availableSerials },
      },
      items: [],
      pages: 1,
      total: 0,
    })
    let reads = 0
    await page.clock.install()
    await page.route("**/api/v3/events?*", (route) =>
      route.fulfill({ json: { items: [], pages: 1 } }),
    )
    await page.route("**/api/v3/inventory?*", async (route) => {
      if (new URL(route.request().url()).searchParams.get("limit") !== "1") return route.fallback()
      if (++reads > 1) return route.fulfill({ json: pool([7, 29], false) })
      started.resolve(route.request())
      await finishOld.promise
      if (oldAnswer === "arrives late") await route.fulfill({ json: pool([7, 29, 41], true) })
      else await route.abort().catch(() => {})
    })
    await page.route("**/api/v3/refresh?force=1", (route) => route.fulfill({ json: {} }))

    try {
      await connect(page)
      const oldRequest = await started.promise
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100))
      await expect(page.locator("#m-left")).toHaveText("—")
      await button(page).press("Enter")
      await expect.poll(() => chain.calls.sent).toBe(1)
      await expect(button(page)).toHaveText("Draw now")
      const refresh = page.waitForRequest((request) => request.url().includes("/api/v3/refresh?"))
      await chain.settle()
      await page.clock.runFor(3_000)
      expect((await refresh).method()).toBe("POST")
      const left = page.locator("#m-left")
      await expect(left).toHaveText("2/100", { timeout: 5_000 })
      expect(reads).toBe(2)
      expect(oldRequest.failure()).toBeNull()
      expect(signed).toHaveLength(1)

      if (oldAnswer === "arrives late") {
        finishOld.resolve()
        const response = await oldRequest.response()
        expect(await response?.finished()).toBeNull()
      }
      await page.clock.runFor(10_001)
      if (oldAnswer === "times out") await expect.poll(() => oldRequest.failure()).not.toBeNull()
      await expect(left).toHaveText("2/100", { timeout: 500 })
      await expect(page.locator("#m-fresh")).toBeEmpty()
      expect(reads).toBe(2)
    } finally {
      finishOld.resolve()
    }
  })
}

for (const earlier of ["available", "unavailable"] as const) {
  test(`a delivered coin updates the pool and recent pulls with an earlier ${earlier} read`, async ({
    page,
  }, info) => {
    const { chain } = await serve(page)
    let draw: Awaited<ReturnType<typeof chain.settle>> | undefined
    let requests = 0,
      initialReplyAt = 0
    const sentAt: number[] = []
    const releaseEarlier = Promise.withResolvers<void>()
    let earlierRequest: Request | undefined
    const retryAfterMs = 6000
    const serials = Array.from({ length: 100 }, (_, i) => i + 1)
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v3/refresh")
        sentAt.push(performance.now())
    })
    await page.route("**/api/v3/refresh?**", async (route) => {
      requests++
      if (requests === 1) initialReplyAt = performance.now()
      await route.fulfill({
        json: {
          result:
            requests === 1 ? { skipped: "fresh", retryAfterMs } : { indexedSlot: chain.slot() },
        },
      })
    })
    await page.route("**/api/v3/inventory?**", async (route) => {
      const updated = requests >= 2
      if (requests === 1 && !earlierRequest) {
        earlierRequest = route.request()
        await releaseEarlier.promise
        if (earlier === "unavailable") {
          await route.fulfill({ status: 503, json: { error: "The index could not answer." } })
          return
        }
      }
      await route.fulfill({
        json: {
          index: {
            indexedAt: Date.now(),
            ageMs: 0,
            pool: {
              seeded: 100,
              pending: 0,
              availableSerials: serials.filter((serial) => !updated || serial !== draw?.position),
            },
          },
        },
      })
    })
    await page.route("**/api/v3/events?**", (route) =>
      route.fulfill({
        json: {
          items:
            draw && requests >= 2
              ? [
                  {
                    kind: "settle",
                    ok: true,
                    serials: [draw.position],
                    signature: draw.signature,
                    blockTime: Math.floor(Date.now() / 1000),
                  },
                ]
              : [],
          pages: 1,
        },
      }),
    )
    await connect(page)
    await expect(page.locator("#m-left")).toHaveText("100/100")
    await page.screenshot({ path: info.outputPath("pool-before.png") })
    await button(page).click()
    await expect(button(page)).toHaveText("Drawing your coin…")
    draw = await chain.settle()
    const settledAt = Date.now()
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toBeVisible()
    await expect.poll(() => requests).toBe(1)
    const revealedAfterMs = performance.now() - sentAt[0]
    await expect.poll(() => !!earlierRequest).toBe(true)
    await pack.getByRole("button", { name: "Skip" }).click()
    await expect(page.locator(".result-card")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.locator("#m-left")).toHaveText("99/100", { timeout: 20_000 })
    await expect(page.locator("#m-recent > li:not([aria-hidden])")).toHaveCount(1)
    const listsAfterMs = Date.now() - settledAt
    expect(sentAt).toHaveLength(2)
    const followUpMs = sentAt[1] - initialReplyAt
    expect(followUpMs).toBeGreaterThanOrEqual(retryAfterMs)
    const earlierResponse = page.waitForResponse(
      (response) => response.request() === earlierRequest,
    )
    releaseEarlier.resolve()
    const old = await earlierResponse
    expect(old.status()).toBe(earlier === "available" ? 200 : 503)
    expect(await old.finished()).toBeNull()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    )
    await expect(page.locator("#m-left")).toHaveText("99/100")
    await expect(page.locator("#m-fresh")).toBeEmpty()
    expect(sentAt).toHaveLength(2)
    await page.screenshot({ path: info.outputPath("pool-after.png") })
    await info.attach("delivery timing", {
      body: JSON.stringify({
        retryAfterMs,
        followUpMs,
        revealedAfterMs,
        listsAfterMs,
        requests,
      }),
      contentType: "application/json",
    })
  })
}

test("a purchase that is not completed returns what it paid", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  chain.pass({ slots: 96 })
  await expect(action(page)).toHaveAttribute("data-purchase-step", "refunding")
  await expect(toast(page)).toContainText(`Returning ${sol(price)}`)
  await chain.refund()
  await page.waitForTimeout(3_000)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "refunding")
  await expect(toast(page)).toContainText(`Returning ${sol(price)}`)
  const refund = await chain.claim()
  await expect(toast(page)).toContainText(`${sol(price)} returned`)
  // Now it is the transaction that paid the price back.
  await expect(transaction(page)).toHaveAttribute("href", new RegExp(`/tx/${refund}`))
  await expect(button(page)).toHaveText("Draw now")
  await expect(page.locator("dialog[open], .result-card")).toHaveCount(0)
  expect(signed).toHaveLength(1)

  // It belongs to this wallet, so it leaves with it.
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(toast(page)).toHaveCount(0)

  // The notice is gone after a reload. Profile still has the refund, and shows no coin or proof for it.
  await page.reload()
  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.locator("input[value=pulls]").check({ force: true })
  const row = page.locator("#p-pulls .rows li")
  await expect(row).toHaveCount(1)
  await expect(row).toContainText("Luster Coin Pack")
  await expect(row.getByText(`Refunded ${sol(price)}`, { exact: true })).toBeVisible()
  await expect(row.getByRole("link")).toHaveAttribute("href", new RegExp(`/tx/${refund}`))
  await expect(row.getByRole("button")).toHaveCount(0)
  // Another wallet in the same browser has no such row.
  const other = await page.context().newPage()
  await serve(other)
  await other.goto("/profile?lang=en&signer=injected")
  await other.locator(".account button").click()
  await other.locator("input[value=pulls]").check({ force: true })
  await expect(other.locator("#p-pulls")).toContainText("No pulls from this browser yet")
})

test("nothing opens the wallet while the buyer cannot draw", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  control.intake = "stopped"
  await press(page)
  await expect(button(page)).toHaveText("Not open now")
  control.intake = "open"
  await expect(button(page)).toHaveText("Draw now")
  await chain.set({ busy: true })
  await press(page)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "busy")
  await chain.set({ busy: false })
  await expect(button(page)).toHaveText("Draw now")
  control.unreadable = true
  await press(page)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "unreadable")
  // While nothing can be read, Draw now explains why it cannot start the purchase.
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "unreadable")
  await expect(toast(page)).toContainText("Can’t check now")
  control.unreadable = false
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("a chain that goes silent does not keep the button waiting", async ({ page }) => {
  const { signed, control } = await serve(page)
  await connect(page)
  control.silent.add("getMinimumBalanceForRentExemption")
  await press(page)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "unreadable")
  expect(signed).toHaveLength(0)
  // The same press that retries the failed cost read requests a signature if the read now succeeds.
  control.silent.clear()
  control.silent.add("getBalance")
  await press(page)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready", { timeout: 15_000 })
  await expect(toast(page)).toContainText("Can’t check now")
  await expect(page.getByRole("dialog", { name: "Add SOL" })).toHaveCount(0)
  expect(control.quoted).toHaveLength(0)
  expect(signed).toHaveLength(0)

  control.silent.clear()
  control.balance = 0
  await press(page)
  await expect(page.getByRole("dialog", { name: "Add SOL" })).toBeVisible({ timeout: 10_000 })
  expect(signed).toHaveLength(0)
})

test("a hidden tab stops asking whether the buyer can draw until it is back", async ({ page }) => {
  const { chain, control } = await serve(page)
  await connect(page)
  const show = (visible: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden })
      document.dispatchEvent(new Event("visibilitychange"))
    }, !visible)
  await show(false)
  // A read that began before may still be on its way.
  await page.waitForTimeout(1_000)
  const before = control.asked.status!
  await page.waitForTimeout(7_000)
  expect(control.asked.status).toBe(before)
  await chain.set({ busy: true })
  await show(true)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "busy", { timeout: 2_000 })
  expect(control.asked.status).toBe(before + 1)
})

test("a declined signature and a refusal both leave the draw to the buyer", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await page.addInitScript(() => {
    const BrowserAudio = window.AudioContext
    const contexts: AudioContext[] = []
    let suspends = 0
    window.AudioContext = class extends BrowserAudio {
      constructor(options?: AudioContextOptions) {
        super(options)
        contexts.push(this)
      }
      // The CI runners have no audio device to move to.
      async setSinkId() {}
      override suspend() {
        suspends++
        return super.suspend()
      }
    }
    Object.assign(window, {
      testDrawAudio: () => ({ states: contexts.map((context) => context.state), suspends }),
    })
  })
  const audio = () =>
    page.evaluate(() =>
      (
        window as typeof window & { testDrawAudio: () => { states: string[]; suspends: number } }
      ).testDrawAudio(),
    )
  await connect(page)
  control.decline = true
  await button(page).click()
  await expect.poll(() => control.declined).toBe(1)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(button(page)).toHaveText("Draw now")
  await expect(action(page).getByRole("status")).toHaveText(
    "Signature cancelled. Nothing was sent.",
  )
  await expect(toast(page)).toHaveCount(0)
  expect(chain.calls.sent).toBe(0)
  await expect.poll(audio).toEqual({ states: ["suspended"], suspends: 1 })
  control.decline = false
  chain.network.send = 7005
  await button(page).click()
  await expect(toast(page)).toContainText("You weren’t charged for the draw")
  await expect(toast(page)).toHaveCount(1)
  await expect.poll(audio).toEqual({ states: ["suspended"], suspends: 2 })
  await page.waitForTimeout(1_000)
  expect(signed).toHaveLength(1)
})

test("another wallet never sees or continues this wallet's purchase", async ({ page }) => {
  const chain = testChain()
  const { signed } = await serve(page, chain)
  await connect(page)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()

  const otherPage = await page.context().newPage()
  const other = await serve(otherPage, testChain())
  await connect(otherPage)
  await expect(action(otherPage)).toHaveAttribute("data-purchase-step", "ready")
  await expect(otherPage.getByRole("dialog", { name: "Open your pack" })).toHaveCount(0)
  expect(other.signed).toHaveLength(0)
  expect(other.chain.calls.sent).toBe(0)
  expect(signed).toHaveLength(1)
})

for (const from of ["/market", "/coins/10", "/profile"]) {
  test(`Draw now on ${from} goes on to the one approval`, async ({ page }) => {
    const { signed, control } = await serve(page)
    await page.goto(from + "?lang=en&signer=injected")
    await page.locator(".account button").click()
    await expect(page.locator(".account-trigger")).toBeVisible()
    await page.locator("#content a[data-free-draw]").first().click()
    await expect(page).toHaveURL((url) => url.pathname === "/")
    await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(signed).toHaveLength(1)
    // The press is used up: coming back later starts nothing.
    await page.reload()
    await expect(button(page)).toHaveText("Draw now")
    expect(signed).toHaveLength(1)
  })

  for (const result of ["pending", "saved"] as const) {
    test(`Draw now on ${from} follows a ${result} purchase without another approval`, async ({
      page,
    }) => {
      const { chain, signed, control } = await serve(page)
      await page.clock.install()
      await connect(page)
      await button(page).click()
      await expect.poll(() => chain.calls.sent).toBe(1)
      const pack = page.getByRole("dialog", { name: "Open your pack" })
      let id: string | null = null
      if (result === "saved") {
        await chain.settle()
        await expect(pack).toBeVisible()
        id = await pack.getAttribute("data-opening-id")
      }
      await page.goto(from + "?lang=en&signer=injected")
      await page.locator(".account button").click()
      await expect(page.locator(".account-trigger")).toBeVisible()
      await page.clock.fastForward(3_100)
      const balance = Promise.withResolvers<void>()
      try {
        control.waitForBalance = balance.promise
        await page.locator("#content a[data-free-draw]").first().click()
        await expect(page).toHaveURL((url) => url.pathname === "/")
        if (result === "pending") {
          await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
          await chain.settle()
        }
        await expect(pack).toBeVisible()
        if (id) await expect(pack).toHaveAttribute("data-opening-id", id)
        await pack.getByRole("button", { name: "Skip" }).click()
        await expect(page.locator(".result-card")).toBeVisible()
        balance.resolve()
        await page.clock.runFor(5_100)
        await expect(pack).toHaveCount(0)
        expect(signed).toHaveLength(1)
        expect(control.quoted).toEqual([BigInt(price)])
      } finally {
        balance.resolve()
      }
    })
  }
}

test("a direct draw URL leaves the wallet alone until the button is pressed", async ({ page }) => {
  const { signed, control } = await serve(page)
  await page.goto("/?lang=en&signer=injected&draw=1&source=%2Fmarket#m-action")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
  expect(control.quoted).toHaveLength(0)
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
})

test("a cancelled linked draw leaves a later Gacha visit ready for a manual draw", async ({
  page,
}) => {
  const { signed, control } = await serve(page)
  await page.goto("/market?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  const draw = page.locator("#content a[data-free-draw]").first()
  await draw.evaluate((link) => {
    link.addEventListener("click", (event) => event.preventDefault(), { once: true })
  })
  await draw.click()
  await expect(page).toHaveURL(/\/market/)
  await page.locator("#main-navigation a[data-locale-path='/']").click()
  await expect(page).toHaveURL((url) => url.pathname === "/")
  await expect(button(page)).toHaveText("Draw now")
  expect(control.quoted).toHaveLength(0)
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(signed).toHaveLength(1)
})

test("unavailable shared intent storage leaves a manual purchase available", async ({ page }) => {
  const { signed, control } = await serve(page)
  await page.addInitScript(() => {
    const write = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!.value
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "luster-used-draw-intents")
        throw new DOMException("Storage unavailable", "QuotaExceededError")
      return write.call(this, key, value)
    }
  })
  await page.goto("/market?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await page.locator("#content a[data-free-draw]").first().click()
  await expect(page).toHaveURL((url) => url.pathname === "/")
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
  expect(control.quoted).toHaveLength(0)
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(signed).toHaveLength(1)
})

test("signing in reads the pool again before anything else", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await chain.set({ busy: true })
  await page.goto("/?lang=en&signer=injected")
  // A visitor is not told about other buyers. The press signs in, and the draw then stops at the taken pool.
  await expect(button(page)).toHaveText("Draw now")
  await button(page).click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "busy")
  await expect(button(page)).toHaveText("Draw now")
  await expect(toast(page)).toContainText("Someone is drawing")
  expect(signed).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
})

test("one lamport decides between buying and adding SOL", async ({ page }) => {
  const { signed, control } = await serve(page)
  const cost = (381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_002
  const needed = balanceForDraw(price, { cost, reserve: 128 * RENT_PER_BYTE })
  control.balance = needed - 1
  await connect(page)
  await button(page).click()
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  await expect(sheet).toContainText(`${sol(needed)} to draw`)
  expect(signed).toHaveLength(0)
  // SOL arrives while the sheet is open. It says so, and the wallet still waits for the buyer.
  control.balance = needed
  await expect(sheet).toContainText("arrived")
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(signed).toHaveLength(1)
})

test("one Draw now press during Add SOL exit works after Draw again", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await connect(page)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  await chain.settle()
  await page.getByRole("button", { name: "Skip", exact: true }).click()

  control.balance = 0
  await page.getByRole("button", { name: "Draw again", exact: true }).click()
  const deposit = page.getByRole("dialog", { name: "Add SOL" })
  await expect(deposit).toHaveCSS("opacity", "1")
  const target = (await button(page).boundingBox())!
  expect(signed).toHaveLength(1)

  control.balance = 1_000_000_000
  await expect(deposit).toContainText("arrived")
  // Give a trusted press a full exit transition to reach the backdrop under test.
  await page.addStyleTag({
    content: "dialog.sheet[data-closing] { transition-duration: 1s !important }",
  })
  await page.keyboard.press("Escape")
  await expect(deposit).toHaveAttribute("data-closing", "")
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2)
  await expect(deposit).toHaveCount(0)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing", { timeout: 5_000 })
  expect(signed).toHaveLength(2)
  expect(chain.calls.sent).toBe(2)
})

test("an unreadable result keeps its transaction and asks for no second signature", async ({
  page,
}) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  const { sendRawTransaction } = chain.rpc
  chain.rpc.sendRawTransaction = async (raw) => {
    control.unreadable = true
    return sendRawTransaction(raw)
  }
  await button(page).click()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  await pack.getByRole("button", { name: "Skip", exact: true }).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "resultUnknown")
  await expect(toast(page)).toContainText("Checking again won’t charge you.")
  const purchase = await transaction(page).getAttribute("href")
  control.unreadable = false
  await toast(page).getByRole("button", { name: "Check again" }).click()
  await expect(pack).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing", { timeout: 60_000 })
  await expect(toast(page)).toHaveCount(0)
  expect(purchase).toMatch(/\/tx\//)
  expect(signed).toHaveLength(1)
})

test("a result tells its value and chance in the buyer's language, whole on every screen", async ({
  page,
}) => {
  const { chain } = await serve(page)
  const buyer = chain.wallet.publicKey.toBase58()
  const damaged = savedPurchase(buyer, { serial: 2, ticket: "1".repeat(32) })
  await savePurchases(page, buyer, [
    savedPurchase(buyer, { serial: 1, poolBefore: 88 }),
    // This browser lost the count, so there is no chance to tell.
    { ...damaged, poolBefore: undefined! },
  ])
  const words = {
    en: ["demo value", "1 of 88, a 1.1% chance"],
    ja: ["参考価格(デモ)", "当選確率 1/88(1.1%)"],
    "zh-CN": ["参考价(演示)", "抽取概率 1/88(1.1%)"],
    ko: ["참고가(데모)", "당첨 확률 1/88(1.1%)"],
  }
  for (const [lang, [value, chance]] of Object.entries(words)) {
    await page.goto(`/profile?lang=${lang}&signer=injected`)
    await page.locator(".account button").click()
    await page.locator("input[value=pulls]").check({ force: true })
    for (const [name, text] of [
      ["Theron Owl", `${value} · ${chance}`],
      ["Myrsa Owl", value],
    ] as const) {
      await page.locator("#p-pulls").getByRole("button", { name, exact: true }).click()
      const line = page.locator("dialog[open] .prize-value")
      // No phone is 280 px wide. There the line has to break, as it would for a long amount.
      for (const width of [280, 360, 390, 1440]) {
        await page.setViewportSize({ width, height: 844 })
        const seen = await line.evaluate((p) => {
          const amount = p.querySelector("b")!
          const phrases = [...p.querySelectorAll(":scope > span")]
          return {
            text: p.textContent.replace(amount.textContent, "").trim(),
            lines: new Set(phrases.map((e) => Math.round(e.getBoundingClientRect().bottom))).size,
            broken: phrases.filter((phrase) => {
              const range = document.createRange()
              range.selectNodeContents(phrase)
              // The amount is taller than the words after it, so a line is where two boxes overlap.
              const boxes = [...range.getClientRects()].filter((box) => box.width)
              return boxes.some((box) => box.top >= boxes[0]!.bottom)
            }).length,
            outside: phrases.some((phrase) => {
              const { left, right } = phrase.getBoundingClientRect()
              return left < 0 || right > document.documentElement.clientWidth
            }),
          }
        })
        expect.soft(seen, `${name}, ${lang} at ${width}px`).toEqual({
          text,
          lines: width === 280 && text !== value ? 2 : expect.any(Number),
          broken: 0,
          outside: false,
        })
      }
      await page.keyboard.press("Escape")
      await expect(page.locator("dialog[open]")).toHaveCount(0)
    }
  }
})
