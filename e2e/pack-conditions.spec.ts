import { expect, type Page } from "@playwright/test"
import { PublicKey } from "@solana/web3.js"

import { clusters } from "../src/clusters"
import type { PurchaseRecord } from "../src/gacha/purchase-record"
import type { Events } from "../src/v3/types"
import { price, serve } from "./draw-chain"
import { purchaseKey, savePurchases } from "./saved-purchase"
import { test } from "./test"

const action = (page: Page) => page.locator("#m-action")
const draw = (page: Page) => action(page).getByRole("button")
const pack = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })
const waitingPack = (page: Page) => page.getByRole("dialog", { name: "Your pack", exact: true })
const result = (page: Page) => page.getByRole("region", { name: "Draw result" })
const notice = (page: Page) => page.locator(".operation-toast")

async function connect(page: Page) {
  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

/** Overrides just the finalized slot on a real fixture ticket snapshot. */
async function reportTicketSlot(
  page: Page,
  chain: Awaited<ReturnType<typeof serve>>["chain"],
  slot: number,
  restored?: { ticket: string; release: Promise<void> },
) {
  const key = purchaseKey(chain.wallet.publicKey.toBase58())
  const ticket =
    restored?.ticket ??
    (await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).open.ticket, key))
  const replied = Promise.withResolvers<void>()
  let reported = false
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getMultipleAccounts" || params[0][0] !== ticket || reported)
      return route.fallback()
    reported = true
    const value = await Promise.all(
      (params[0] as string[]).map(async (address) => {
        const account = await chain.rpc.getAccountInfo(new PublicKey(address))
        return (
          account && {
            owner: account.owner.toBase58(),
            data: [account.data.toString("base64"), "base64"],
            executable: false,
            lamports: 1,
            rentEpoch: 0,
            space: account.data.length,
          }
        )
      }),
    )
    await restored?.release
    await route.fulfill({ json: { jsonrpc: "2.0", id, result: { context: { slot }, value } } })
    replied.resolve()
  })
  return replied
}

test("an older finalized snapshot does not reverse a refund in progress", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await page.clock.install()
  await connect(page)
  await draw(page).click()
  await expect(pack(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  const slotBeforeExpiry = chain.slot()
  chain.pass({ slots: 100 })
  await expect(notice(page)).toContainText("Returning")
  await expect(pack(page)).toHaveCount(0)
  const replied = await reportTicketSlot(page, chain, slotBeforeExpiry)
  await replied.promise
  await page.clock.runFor(750)
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  await expect(notice(page)).toContainText("Returning", { timeout: 300 })
  await expect(pack(page)).toHaveCount(0)
  expect([signed.length, chain.calls.sent]).toEqual([1, 1])
})

test("a finalized coin result is still available after the returning notice", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.clock.install()
  await connect(page)
  await draw(page).click()
  await expect(pack(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  // The first provider sees an expired pending ticket. The finalized result that
  // follows settled before the deadline and comes from a newer snapshot.
  const reportedSlot = chain.slot() + 100
  await reportTicketSlot(page, chain, reportedSlot)
  await expect(notice(page)).toContainText("Returning")
  await expect(pack(page)).toHaveCount(0)
  await chain.settle()
  chain.pass({ slots: reportedSlot - chain.slot() + 1 })
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(result(page)).toBeVisible()
  console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
  expect([signed.length, chain.calls.sent]).toEqual([1, 1])
})

for (const ending of ["coin", "refund", "only unavailable"] as const) {
  test(`returning stays visible through unavailable and stale reads (${ending})`, async ({
    page,
  }) => {
    const { chain, signed } = await serve(page)
    await page.clock.install()
    await connect(page)
    await draw(page).click()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
    const oldSlot = chain.slot()
    const expiredSlot = oldSlot + 100
    // The chain fixture can still settle. This provider has already observed the deadline.
    await reportTicketSlot(page, chain, expiredSlot)
    await expect(notice(page)).toContainText("Returning")
    await expect(pack(page)).toHaveCount(0)
    const ticket = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!).open.ticket as string,
      purchaseKey(chain.wallet.publicKey.toBase58()),
    )
    let reads = 0
    let hold = true
    await page.route(clusters.devnet.rpc + "**", async (route) => {
      const { id, method, params } = route.request().postDataJSON()
      if (!hold || method !== "getMultipleAccounts" || params[0][0] !== ticket)
        return route.fallback()
      if (params[1]?.minContextSlot === undefined) reads++
      const missing = ending === "only unavailable" || reads % 2 === 1
      const value = missing
        ? [null, null]
        : await Promise.all(
            (params[0] as string[]).map(async (address) => {
              const account = await chain.rpc.getAccountInfo(new PublicKey(address))
              return (
                account && {
                  owner: account.owner.toBase58(),
                  data: [account.data.toString("base64"), "base64"],
                  executable: false,
                  lamports: 1,
                  rentEpoch: 0,
                  space: account.data.length,
                }
              )
            }),
          )
      const slot = missing ? expiredSlot + 40 : oldSlot
      await route.fulfill({ json: { jsonrpc: "2.0", id, result: { context: { slot }, value } } })
    })
    let packAppeared = false
    await page.exposeFunction("reportReopenedPack", () => {
      packAppeared = true
    })
    await page.evaluate(() => {
      new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes)
            if (node instanceof Element && node.matches("dialog[data-opening-id]"))
              void (
                window as unknown as { reportReopenedPack(): Promise<void> }
              ).reportReopenedPack()
      }).observe(document.body, { childList: true, subtree: true })
    })
    const count = ending === "only unavailable" ? 2 : 4
    for (let i = 1; i <= count; i++) {
      await expect
        .poll(async () => {
          if (reads < i) await page.clock.runFor(700)
          return reads
        })
        .toBeGreaterThanOrEqual(i)
      await page.clock.runFor(350)
      await expect(notice(page), `after read ${i}`).toContainText("Returning")
      await expect(pack(page)).toHaveCount(0)
    }
    expect(packAppeared).toBe(false)
    hold = false
    if (ending === "coin") {
      await chain.settle()
      chain.pass({ slots: expiredSlot - chain.slot() + 1 })
      await page.clock.fastForward(5_500)
      await pack(page).getByRole("button", { name: "Skip" }).click()
      await expect(result(page)).toBeVisible()
    } else if (ending === "refund") {
      chain.pass({ slots: 150 })
      await chain.refund()
      await chain.claim()
      await page.clock.fastForward(5_500)
      await expect(notice(page)).toContainText("SOL returned")
      await expect(pack(page)).toHaveCount(0)
    }
    console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
    expect([signed.length, chain.calls.sent]).toEqual([1, 1])
  })
}

async function stallOpening(page: Page) {
  const release = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch()
    const code = await response.text()
    if (code.includes("Open your pack") && code.includes("openingId")) {
      opened.resolve()
      await release.promise
      await route.fulfill({ response })
      answered.resolve()
      return
    }
    await route.fulfill({ response })
  })
  return { release: release.resolve, opened: opened.promise, answered: answered.promise }
}

const packOrders = [
  "Returning → coin → deadline",
  "Returning → deadline → coin",
  "deadline → Returning → coin",
  "deadline → coin",
  "deadline → Returning → refund",
] as const

for (const width of [1440, 390]) {
  for (const hidden of [true, false]) {
    for (const order of packOrders) {
      test(`pack outcome after ${order} (${hidden ? "hidden" : "visible"}, ${width}px)`, async ({
        page,
        browserName,
      }, info) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
        await page.emulateMedia({ reducedMotion: "reduce" })
        const restore = process.env.DRAW_ACCOUNT_E2E === "1"
        const { chain, control, signed } = await serve(page, undefined, { injectSigner: !restore })
        const address = chain.wallet.publicKey.toBase58()
        const saved = restore ? await chain.startLegacy(price) : undefined
        let restoredSignatures = 0
        if (saved) {
          await page.goto("/?lang=en")
          await savePurchases(page, address, [], [], saved)
          await page.exposeFunction("recordRestoredPackSignature", () => {
            restoredSignatures++
          })
          await page.addInitScript((address) => {
            localStorage.setItem("privy:draw-account-fixture", JSON.stringify({ id: "A", address }))
            const browser = window as typeof window & { recordRestoredPackSignature(): void }
            window.addEventListener("draw-account-test-sign", () =>
              browser.recordRestoredPackSignature(),
            )
          }, address)
        }
        const download = await stallOpening(page)
        const key = purchaseKey(address)
        const readPurchase = () =>
          page.evaluate((key) => JSON.parse(localStorage.getItem(key)!) as PurchaseRecord, key)
        const showTab = (visible: boolean) =>
          page.evaluate((hidden) => {
            Object.defineProperty(document, "hidden", { configurable: true, value: hidden })
            document.dispatchEvent(new Event("visibilitychange"))
          }, !visible)
        const wakeHiddenRead = () =>
          page.evaluate(() => {
            // Wake the purchase reader without yielding a frame or a read with the tab visible.
            Object.defineProperty(document, "hidden", { configurable: true, value: false })
            document.dispatchEvent(new Event("visibilitychange"))
            Object.defineProperty(document, "hidden", { configurable: true, value: true })
          })
        const see = notice(page).getByRole("button", { name: "See it" })
        const recent = (signature: string) =>
          page.locator(`#m-recent li[data-signature="${signature}"]`)
        const operations = () => ({
          quotes: control.asked.quote ?? 0,
          signatures: restore ? restoredSignatures : signed.length,
          sends: control.asked.sendTransaction ?? 0,
          chainSends: chain.calls.sent,
        })
        const atStep = async (step: string, advanceMs: number) => {
          await expect
            .poll(
              async () => {
                const current = await action(page).getAttribute("data-purchase-step")
                if (current !== step && advanceMs >= 100) {
                  advanceMs -= 100
                  await page.clock.runFor(100)
                }
                return current
              },
              { intervals: [20], timeout: 3_000 },
            )
            .toBe(step)
        }
        const restoredRead = Promise.withResolvers<void>()
        const refundBeforeDeadline = order.startsWith("Returning")
        const restoredSlot = chain.slot() + 100
        const replied =
          saved && refundBeforeDeadline
            ? await reportTicketSlot(page, chain, restoredSlot, {
                ticket: saved.ticket,
                release: restoredRead.promise,
              })
            : undefined
        let indexed: Events["items"] = []
        await page.route("**/api/v3/events?**", (route) =>
          route.fulfill({ json: { items: indexed, pages: 1 } }),
        )
        try {
          await page.clock.install()
          if (saved) await page.reload({ waitUntil: "commit" })
          else {
            await connect(page)
            await draw(page).click()
            await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
          }
          await download.opened
          await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 50)))
          if (hidden) await showTab(false)
          const ticket = (await readPurchase()).open?.ticket
          expect(ticket).toBeTruthy()
          const expiredSlot = replied ? restoredSlot : chain.slot() + 100
          const returning = async () => {
            const reported = replied ?? (await reportTicketSlot(page, chain, expiredSlot))
            restoredRead.resolve()
            if (!replied && refundBeforeDeadline) {
              if (hidden) await wakeHiddenRead()
              else await showTab(true)
            }
            await atStep("refunding", refundBeforeDeadline ? 0 : 5_000)
            await reported.promise
          }
          if (refundBeforeDeadline) await returning()
          const early = order === "Returning → coin → deadline"
          if (!early) await page.clock.runFor(3_100)
          if (!refundBeforeDeadline && !hidden) {
            await expect(waitingPack(page)).toBeVisible()
            await expect(result(page)).toHaveCount(0)
          }
          if (!refundBeforeDeadline && order.includes("Returning")) await returning()

          if (order.endsWith("refund")) {
            chain.pass({ slots: expiredSlot - chain.slot() + 50 })
            await chain.refund()
            await chain.claim()
            await page.clock.runFor(2_510)
            await atStep("ready", 5_000)
            await expect(notice(page)).toContainText("SOL returned")
            const record = await readPurchase()
            expect(record.refunds.map(({ ticket }) => ticket)).toEqual([ticket])
            expect(record.results).toHaveLength(0)
          } else {
            const won = await chain.settle()
            if (order.includes("Returning")) chain.pass({ slots: expiredSlot - chain.slot() + 1 })
            const entry = {
              signature: won.signature,
              serials: [won.position],
              slot: chain.slot(),
              kind: "settle" as const,
              ok: true,
              blockTime: null,
            }
            indexed = [
              entry,
              { ...entry, signature: "other-draw", serials: [100], slot: entry.slot - 1 },
            ]
            await page.clock.runFor(2_510)
            await atStep("ready", early ? 200 : 5_000)
            expect((await readPurchase()).results.map(({ ticket }) => ticket)).toEqual([ticket])
            if (!hidden && order === "deadline → coin") {
              await expect(result(page)).toBeVisible()
              await expect(see).toHaveCount(0)
            }
            if (hidden || order.includes("Returning")) {
              await expect(recent("other-draw")).toHaveCount(1)
              await expect(recent(won.signature)).toHaveCount(0)
              expect((await readPurchase()).open?.ticket).toBe(ticket)
            }
          }
          if (hidden) {
            await expect(result(page)).toHaveCount(0)
            await expect(see).toHaveCount(0)
          }
          const beforeReturn = operations()
          const expected = restore ? 0 : 1
          console.info("mock operations before return", beforeReturn)
          expect(beforeReturn).toEqual({
            quotes: expected,
            signatures: expected,
            sends: expected,
            chainSends: expected,
          })

          if (early) await page.clock.runFor(750)
          // Give some cases the late module before returning, and the others just after returning.
          if (order === "Returning → deadline → coin") {
            download.release()
            await download.answered
          }
          if (hidden) await showTab(true)
          await page.clock.runFor(350)
          download.release()
          await download.answered
          await page.clock.runFor(350)
          if (early && hidden && !restore && browserName === "chromium")
            await page.screenshot({
              animations: "disabled",
              path: info.outputPath("after-return.png"),
            })
          await expect(pack(page)).toHaveCount(0)
          await expect(waitingPack(page)).toHaveCount(0)
          if (order.endsWith("refund")) {
            await expect(notice(page)).toContainText("SOL returned")
            await expect(notice(page)).toHaveCount(1)
            await expect(result(page).or(see)).toHaveCount(0)
          } else {
            const needsNotice = hidden && order.includes("Returning")
            const ready = needsNotice ? see : result(page).or(see)
            await expect(ready).toHaveCount(1, { timeout: 2_000 })
            await expect(ready).toBeVisible()
            const own = recent(indexed[0]!.signature)
            if (needsNotice || (await see.isVisible())) {
              await expect(result(page)).toHaveCount(0)
              await expect(notice(page)).toContainText("Your coin is here")
              expect((await readPurchase()).open?.ticket).toBe(ticket)
              await expect(own).toHaveCount(0)
              await see.dispatchEvent("click")
              await expect
                .poll(async () => {
                  await page.clock.runFor(100)
                  return result(page).count()
                })
                .toBe(1)
            }
            await expect(result(page)).toBeVisible()
            await expect(see).toHaveCount(0)
            await expect.poll(async () => (await readPurchase()).open).toBeUndefined()
            await expect(own).toHaveCount(1)
            if (early && hidden && !restore && browserName === "chromium")
              await page.screenshot({ animations: "disabled", path: info.outputPath("result.png") })
          }
          console.info("mock operations after return", operations())
          expect(operations()).toEqual(beforeReturn)
        } finally {
          restoredRead.resolve()
          download.release()
        }
      })
    }
  }
}

test("a stalled opening download still lets the buyer see and close the result", async ({
  page,
}) => {
  const { chain, signed } = await serve(page)
  const download = await stallOpening(page)
  try {
    await page.clock.install()
    await connect(page)
    await draw(page).click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    await download.opened
    await chain.settle()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await page.clock.fastForward(15_000)
    console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
    await expect(result(page)).toBeVisible({ timeout: 1_000 })
    download.release()
    await download.answered
    await page.clock.runFor(500)
    await expect(pack(page)).toHaveCount(0)
    await page
      .getByRole("dialog", { name: /./ })
      .getByRole("button", { name: "Close", exact: true })
      .click()
    await expect(result(page)).toHaveCount(0)
    expect([signed.length, chain.calls.sent]).toEqual([1, 1])
  } finally {
    download.release()
  }
})

test("a waiting sheet switches straight to the result when the coin arrives", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const { chain, signed } = await serve(page)
  const download = await stallOpening(page)
  try {
    await page.clock.install()
    await connect(page)
    await draw(page).click()
    await download.opened
    await page.clock.fastForward(3_500)
    const waiting = waitingPack(page)
    await expect(waiting.getByRole("heading", { name: "Your pack", exact: true })).toBeVisible()
    await expect(result(page)).toHaveCount(0)
    await chain.settle()
    await expect(result(page)).toBeVisible()
    await expect(waiting).toHaveCount(0)
    await expect(pack(page)).toHaveCount(0)
    expect([signed.length, chain.calls.sent]).toEqual([1, 1])
  } finally {
    download.release()
  }
})

test("a stalled opening download gives a waiting buyer a way to close and see the coin later", async ({
  page,
}) => {
  const { chain, signed } = await serve(page)
  const download = await stallOpening(page)
  try {
    await page.clock.install()
    await connect(page)
    await draw(page).click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    await download.opened
    await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
    await page.clock.fastForward(15_000)
    const wait = page.getByText("You can close this and come back later.", { exact: true })
    console.info("mock operations", { signatures: signed.length, purchases: chain.calls.sent })
    await expect(wait).toBeVisible({ timeout: 1_000 })
    const waiting = waitingPack(page)
    await expect(waiting.getByRole("heading", { name: "Your pack", exact: true })).toBeVisible()
    download.release()
    await download.answered
    await page.clock.runFor(500)
    await expect(wait).toBeVisible()
    await waiting.getByRole("button", { name: "Close", exact: true }).click()
    await expect(waiting).toHaveCount(0)
    await expect(result(page)).toHaveCount(0)
    await chain.settle()
    await notice(page).getByRole("button", { name: "See it" }).click()
    await pack(page).getByRole("button", { name: "Skip" }).click()
    await expect(result(page)).toBeVisible()
    expect([signed.length, chain.calls.sent]).toEqual([1, 1])
  } finally {
    download.release()
  }
})

async function closeWaitingPack(page: Page) {
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "wait")
  await page.clock.fastForward(10_100)
  await pack(page).getByRole("button", { name: "Close", exact: true }).click()
  await expect(pack(page)).toHaveCount(0)
}

for (const saved of [false, true]) {
  const when = saved ? "saves the shown result" : "shows the result but cannot save it"
  test(`pressing Draw now after another tab ${when} completes without a stale pack`, async ({
    page,
    context,
  }) => {
    const { chain, control, signed } = await serve(page)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.clock.install()
    await connect(page)
    await draw(page).click()
    await expect.poll(() => chain.calls.sent).toBe(1)
    const key = purchaseKey(chain.wallet.publicKey.toBase58())
    const openTicket = (tab: Page) =>
      tab.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "{}").open?.ticket as string | undefined,
        key,
      )
    const oldTicket = await openTicket(page)
    expect(oldTicket).toBeTruthy()
    await closeWaitingPack(page)
    expect([signed.length, control.asked.sendTransaction, chain.calls.sent]).toEqual([1, 1, 1])
    await chain.settle()
    await expect(notice(page).getByRole("button", { name: "See it" })).toBeVisible()
    const other = await context.newPage()
    const followed = await serve(other, chain)
    await connect(other)
    await page.evaluate((ticket) => {
      document.body.dataset.oldPacks = "0"
      new MutationObserver((mutations) => {
        for (const mutation of mutations)
          for (const node of mutation.addedNodes)
            if (node instanceof HTMLDialogElement && node.dataset.openingId === ticket)
              document.body.dataset.oldPacks = String(Number(document.body.dataset.oldPacks) + 1)
      }).observe(document.body, { childList: true, subtree: true })
    }, oldTicket)
    if (!saved) {
      await other.evaluate((key) => {
        const setItem = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!
          .value as Storage["setItem"]
        Storage.prototype.setItem = function (this: Storage, name, value) {
          if (name === key && !JSON.parse(value).open) {
            document.body.dataset.seenWriteBlocked = "true"
            throw new DOMException("The fixture blocks the seen write", "QuotaExceededError")
          }
          setItem.call(this, name, value)
        }
      }, key)
    }
    await pack(other).getByRole("button", { name: "Skip" }).click()
    await expect(result(other)).toBeVisible()
    if (saved) await expect.poll(() => openTicket(other)).toBeUndefined()
    else {
      await expect(other.locator("body")).toHaveAttribute("data-seen-write-blocked", "true")
      expect(await openTicket(other)).toBe(oldTicket)
    }
    // The first tab has not been asked to refresh its own view of the purchase.
    await draw(page).dispatchEvent("click")
    if (saved) {
      await expect.poll(() => chain.calls.sent).toBe(2)
      const newTicket = await openTicket(page)
      expect(newTicket).toBeTruthy()
      expect(newTicket).not.toBe(oldTicket)
      await pack(page).getByRole("button", { name: "Skip" }).click()
      await chain.settle()
    }
    await expect(result(page)).toBeVisible()
    await expect.poll(() => openTicket(page)).toBeUndefined()
    await expect(page.locator("body")).toHaveAttribute("data-old-packs", saved ? "0" : "1")
    const secondPress = {
      signatures: signed.length - 1,
      sends: (control.asked.sendTransaction ?? 0) - 1,
      purchases: chain.calls.sent - 1,
    }
    console.info("mock operations", { firstPress: [1, 1, 1], secondPress })
    const expected = saved ? 1 : 0
    expect(secondPress).toEqual({ signatures: expected, sends: expected, purchases: expected })
    expect([followed.signed.length, followed.control.asked.sendTransaction ?? 0]).toEqual([0, 0])
    await other.close()
  })
}
