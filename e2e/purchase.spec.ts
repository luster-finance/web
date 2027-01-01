// The built site with a wallet, a chain and a quote service the test controls. The page, the SDK and the saved
// record are the real ones, so this follows a purchase the way a buyer does.
import { expect, type Page, type Request, type Route } from "@playwright/test"
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SYSVAR_SLOT_HASHES_PUBKEY,
  Transaction,
} from "@solana/web3.js"
import bs58 from "bs58"

import { clusters } from "../src/clusters"
import { restoreEcvrfProof } from "../src/contracts/idl/sdk/gacha.mts"
import { balanceForDraw } from "../src/edition/draw-balance"
import { purchaseRecord, SHARE_MS } from "../src/gacha/purchase-record"
import { aboutSol, sol } from "../src/gacha/purchase-view"
import { assertWalletLamports, testChain } from "../tests/purchase-fixture"
import { price, RENT_PER_BYTE, serve } from "./draw-chain"
import { installPausedClock } from "./paused-clock"
import { servePrivy } from "./phantom"
import { markDocument } from "./same-document"
import { purchaseKey, savedPurchase, savePurchases } from "./saved-purchase"
import { test } from "./test"

const action = (page: Page) => page.locator("#m-action")
const button = (page: Page) => action(page).getByRole("button")
/** What the panel says to screen readers. */
const spoken = (page: Page) => action(page).getByRole("status")
const atStep = (page: Page, step: string) =>
  expect(action(page)).toHaveAttribute("data-purchase-step", step)
const toast = (page: Page) => page.locator(".operation-toast")
const transaction = (page: Page) => toast(page).getByRole("link", { name: "Transaction" })
const pack = (page: Page) => page.getByRole("dialog", { name: "Open your pack" })

/** Presses at once. The page also reads on its own, and may already have the answer the press would bring. */
const press = (page: Page) => button(page).dispatchEvent("click")

async function connectInjected(page: Page, hash = "") {
  await page.goto("/?lang=en&signer=injected" + hash)
  await page.locator(".account button").click()
}

async function connect(page: Page, hash = "") {
  await connectInjected(page, hash)
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
}

type PageRecordEvents = {
  requested: number
  refused: number
  saved: number
  notices: number
  starts: number
}

async function observeRecord(page: Page, key: string, fault: "write" | "lock" | null) {
  await page.addInitScript(
    ({ key, fault }) => {
      const events: PageRecordEvents = { requested: 0, refused: 0, saved: 0, notices: 0, starts: 0 }
      Object.defineProperty(window, "recordEvents", { value: events })
      const set = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!.value as (
        this: Storage,
        name: string,
        value: string,
      ) => void
      Storage.prototype.setItem = function (name, value) {
        if (this !== localStorage || name !== key || JSON.parse(value).open)
          return set.call(this, name, value)
        if (fault === "write") {
          fault = null
          events.refused++
          throw new DOMException("Storage fixture", "QuotaExceededError")
        }
        set.call(this, name, value)
        events.saved++
      }
      const locks = navigator.locks
      const request = locks.request.bind(locks)
      locks.request = ((...args: unknown[]) => {
        if (args[0] === key + ":update") {
          events.requested++
          if (fault === "lock") {
            fault = null
            events.refused++
            return Promise.reject(new DOMException("Lock fixture", "AbortError"))
          }
        }
        return Reflect.apply(request, locks, args)
      }) as typeof locks.request
      let showedNotice = false
      let started = false
      new MutationObserver(() => {
        const notice = Array.from(document.querySelectorAll(".operation-toast")).some((toast) =>
          toast.textContent?.includes("You weren’t charged for the draw"),
        )
        if (notice && !showedNotice) events.notices++
        showedNotice = notice
        const step = document.querySelector("#m-action")?.getAttribute("data-purchase-step")
        const starting = step === "preparing" || step === "wallet"
        if (starting && !started) events.starts++
        started = starting
      }).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      })
    },
    { key, fault },
  )
  return {
    events: () => page.evaluate(() => Reflect.get(window, "recordEvents") as PageRecordEvents),
    open: () =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}").open ?? null, key),
  }
}

for (const width of [1440, 390]) {
  test.describe(`purchase tracking at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })
    for (const [index, scenario] of (["pages", "write", "lock", "finish"] as const).entries()) {
      test(`settles a purchase across pages ${index + 1}`, async ({ page, context }) => {
        const other = await context.newPage()
        const first = await serve(page)
        const second = await serve(other, first.chain)
        const buyer = first.chain.buyer.toBase58()
        const saved = savedPurchase(buyer)
        const open = {
          requestId: "7".repeat(32),
          ticket: saved.ticket,
          signature: saved.signature,
          lastValidBlockHeight: 899,
          paid: price,
        }
        const key = purchaseKey(buyer)
        const record = await observeRecord(
          page,
          key,
          scenario === "write" || scenario === "lock" ? scenario : null,
        )
        const following = await observeRecord(other, key, null)
        await savePurchases(page, buyer, [], [], open)
        await Promise.all([installPausedClock(page), installPausedClock(other)])
        const firstCopy = Promise.withResolvers<void>()
        let waiting = false
        await page.route("**/ecvrf-proofs/**", async (route) => {
          waiting = true
          await firstCopy.promise
          await route.fallback()
        })
        const proofReads = () => second.control.asked.proof ?? 0
        await other.route(clusters.devnet.rpc + "**", (route) => {
          const { method, id, params } = route.request().postDataJSON()
          const slot = first.chain.slot()
          if (
            scenario === "pages" &&
            method === "getSignatureStatuses" &&
            params[0][0] === open.signature
          ) {
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id,
                result: {
                  context: { slot },
                  value: [
                    { slot, confirmations: null, err: null, confirmationStatus: "finalized" },
                  ],
                },
              },
            })
          }
          if (scenario !== "pages" && method === "getEpochInfo") {
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id,
                result: {
                  blockHeight: 899,
                  absoluteSlot: slot,
                  epoch: 1,
                  slotIndex: 1,
                  slotsInEpoch: 432_000,
                },
              },
            })
          }
          return route.fallback()
        })
        const attempts = { quote: 0, signature: 0, send: 0 }
        for (const [tab, fixture] of [
          [page, first],
          [other, second],
        ] as const) {
          fixture.control.signing = async () => {
            attempts.signature++
            throw new Error("Signature fixture")
          }
          await tab.route("**/api/gacha/quote", (route) => {
            attempts.quote++
            return route.abort()
          })
          await tab.route(clusters.devnet.rpc + "**", (route) => {
            if (route.request().postDataJSON().method !== "sendTransaction") return route.fallback()
            attempts.send++
            return route.abort()
          })
        }
        try {
          await connectInjected(page)
          await expect.poll(() => waiting, { message: "first page read", timeout: 4500 }).toBe(true)
          await connectInjected(other)
          await atStep(other, "confirming")
          if (scenario === "pages") {
            await expect.poll(proofReads).toBe(1)
            await expect.poll(record.open).toEqual({ ...open, confirmed: true })
            await expect.poll(() => following.events().then(({ requested }) => requested)).toBe(1)
          }
          firstCopy.resolve()
          if (scenario === "pages") {
            const lockName = key + ":update"
            const pending = () =>
              page.evaluate(async (name) => {
                const state = await navigator.locks.query()
                return (
                  state.held?.some((lock) => lock.name === name) &&
                  state.pending?.some((lock) => lock.name === name)
                )
              }, lockName)
            await expect.poll(pending).toBe(true)
            await other.clock.runFor(SHARE_MS)
            await expect(action(page)).toHaveAttribute("data-purchase-step", "resultUnknown", {
              timeout: 3500,
            })
            const reads = first.control.asked.getSignatureStatuses!
            await page.clock.runFor(2_500)
            await expect.poll(() => first.control.asked.getSignatureStatuses).toBeGreaterThan(reads)
            await expect.poll(record.open).toEqual({ ...open, confirmed: true })
            await expect.poll(record.events).toMatchObject({ notices: 0, saved: 0 })
            expect(await following.events()).toMatchObject({ notices: 0, saved: 0 })
          } else {
            if (scenario !== "finish") {
              await expect.poll(record.events).toMatchObject({ refused: 1 })
              await expect(action(page)).toHaveAttribute("data-purchase-step", "resultUnknown", {
                timeout: 3500,
              })
              await expect.poll(record.open).toEqual(open)
              await expect.poll(record.events).toMatchObject({ notices: 0, saved: 0 })
              await page.clock.runFor(2_500)
            }
            await expect(toast(page)).toContainText("The purchase didn’t go through.")
            await expect.poll(record.open).toBeNull()
            await page.clock.runFor(SHARE_MS + 2_500)
            await expect.poll(record.events).toMatchObject({ notices: 1, saved: 1 })
          }
        } finally {
          firstCopy.resolve()
          expect(attempts).toEqual({ quote: 0, signature: 0, send: 0 })
          expect(first.chain.calls.sent).toBe(0)
          if (!page.isClosed() && !other.isClosed())
            expect((await record.events()).starts + (await following.events()).starts).toBe(0)
        }
      })
    }
  })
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

// If this breaks, a pack that never gets its coin opens over the page, for a coin the buyer has already seen.
test("a read that began before another tab showed the coin does not open its pack again", async ({
  page,
  context,
}) => {
  const { chain, control, signed } = await serve(page)
  await page.clock.install()
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await closeWaitingPack(page)
  // From here this tab's reads hang, as on a poor line.
  const reads = ["getSignatureStatuses", "getMultipleAccounts", "getAccountInfo"]
  const asked = () => reads.reduce((sum, method) => sum + (control.asked[method] ?? 0), 0)
  for (const method of reads) control.silent.add(method)
  const before = asked()
  await expect.poll(asked).toBeGreaterThan(before)

  await chain.settle()
  const other = await context.newPage()
  await serve(other, chain)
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
  await other.close()

  await atStep(page, "drawing")
  await press(page)
  // The hanging read gives up. The next one finds the coin that was already shown.
  await page.clock.fastForward(15_000)
  await atStep(page, "ready")
  await expect(pack(page)).toHaveCount(0)
  await expect(page.locator(".result-card")).toHaveCount(0)
  control.silent.clear()
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(2)
  expect(signed).toHaveLength(2)
})

test("the public proof route keeps missing and malformed keys out of the HTML renderer", async ({
  request,
}) => {
  const { genesisHash, programId } = clusters.devnet
  const ticket = Keypair.generate().publicKey.toBase58()
  const signature = bs58.encode(new Uint8Array(64).fill(7))
  const path = `/ecvrf-proofs/${genesisHash}/${programId}/${ticket}/${signature}.json`
  for (const url of [path, path.replace(".json", ".html"), "/ecvrf-proofs"]) {
    const response = await request.get(url, { headers: { accept: "text/html" } })
    expect(response.status()).toBe(404)
    expect(response.headers()["cache-control"]).toBe("no-store")
    expect(response.headers()["access-control-allow-origin"]).toBe("*")
    expect(await response.text()).toBe("")
  }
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
  await atStep(page, "drawing")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

test("one approval buys one coin, for the price on the page", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  const rateLimits: string[] = []
  page.on("response", (response) => {
    if (response.status() !== 429) return
    const url = new URL(response.url())
    const destination =
      url.hostname === new URL(clusters.devnet.rpc).hostname
        ? "primary public RPC"
        : url.hostname === "solana-devnet.api.onfinality.io"
          ? "second block-value provider"
          : url.origin === new URL(page.url()).origin
            ? url.pathname.startsWith("/ecvrf-proofs/")
              ? "published proof"
              : url.pathname
            : "other origin"
    rateLimits.push(`${response.request().method()} ${destination}`)
  })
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
  // The coin has arrived, so its reads do not count as reads of the proof below.
  await atStep(page, "ready")
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
  const errors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(error.message))
  const beforeProof = { ...control.asked }
  await result.getByText("Proof", { exact: true }).click()
  await expect(result.locator(".draw-checks .ok").first()).toHaveText(
    /Draw calculation verified with Luster’s proof/,
  )
  await expect(result).toContainText("1/100")
  await expect.poll(() => control.asked.secondBlockProvider ?? 0).toBeGreaterThan(0)
  expect((control.asked.getSlot ?? 0) - (beforeProof.getSlot ?? 0)).toBe(2)
  expect((control.asked.getTransaction ?? 0) - (beforeProof.getTransaction ?? 0)).toBe(4)
  expect(control.asked.proof ?? 0).toBe(0)
  expect(rateLimits, "requests that returned HTTP 429").toEqual([])
  expect(errors).toEqual([])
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

const onPackEntry = (page: Page) => page.evaluate(() => !!history.state?.lusterPack)

// If this breaks, a buyer whose phone goes Back past an open pack cannot find the coin again, or pays for it twice.
test("Back past an open pack and Forward lead to the same coin for one payment", async ({
  page,
}) => {
  const { chain, signed, control } = await serve(page)
  await page.goto("/market?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await page.locator("#content a[data-free-draw]").first().click()
  await expect(pack(page)).toBeVisible()
  const id = (await pack(page).getAttribute("data-opening-id"))!
  await expect.poll(() => onPackEntry(page)).toBe(true)

  await page.evaluate(() => history.back())
  await expect.poll(() => onPackEntry(page)).toBe(false)
  await expect(pack(page)).toHaveAttribute("data-opening-id", id)
  await page.keyboard.press("Tab")
  await page.goBack()
  await expect(page).toHaveURL((url) => url.pathname === "/market")
  await expect(pack(page)).toHaveCount(0)

  await chain.settle()
  await page.goForward()
  await expect(pack(page)).toHaveAttribute("data-opening-id", id)
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await expect.poll(() => onPackEntry(page)).toBe(false)
  await page.goBack()
  await expect(page).toHaveURL((url) => url.pathname === "/market")
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
  expect(control.quoted).toEqual([BigInt(price)])
})

/** Gacha with a page behind it, and a wallet whose approval is outside Gacha. */
async function connectFromMarket(page: Page, hash?: string) {
  await page.goto("/market?lang=en")
  await connect(page, hash)
}

for (const backFirst of [false, true])
  test(`one Back leaves Gacha even after Forward to a finished pack (${backFirst ? "Back before the result" : "result first"})`, async ({
    page,
  }) => {
    const { chain, signed, control } = await serve(page)
    await connectFromMarket(page)
    await button(page).click()
    await expect(pack(page)).toHaveAttribute("data-phase", "idle")
    await expect.poll(() => onPackEntry(page)).toBe(true)

    const id = await pack(page).getAttribute("data-opening-id")
    if (backFirst) {
      await page.goBack()
      await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
    }
    await chain.settle()
    await pack(page).getByRole("button", { name: "Skip" }).click()
    await expect(page.locator(".result-card")).toBeVisible()
    await page.getByRole("button", { name: "Close", exact: true }).click()
    await expect.poll(() => onPackEntry(page)).toBe(false)

    // Take Forward before the reloaded page's client code can mount, as on a slow reload.
    const scripts = "**/_next/static/chunks/*.js"
    const client = Promise.withResolvers<void>()
    const heldScripts = new Set<Request>()
    await page.route(scripts, async (route) => {
      heldScripts.add(route.request())
      await client.promise
      heldScripts.delete(route.request())
      await route.continue()
    })
    try {
      const sameDocument = await markDocument(page)
      heldScripts.clear()
      await page.reload({ waitUntil: "commit" })
      // Chromium can report commit before its page is ready for a history command.
      await expect.poll(sameDocument).toBe(false)
      await expect(page.locator("#content")).toBeAttached()
      await expect
        .poll(() => heldScripts.size, { message: "Client scripts are held before Forward" })
        .toBeGreaterThan(0)
      await page.goForward({ waitUntil: "commit" })
    } finally {
      client.resolve()
    }
    await expect(page).toHaveURL((url) => url.pathname === "/")
    await expect.soft.poll(() => onPackEntry(page), { timeout: 5_000 }).toBe(false)
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market", { timeout: 5_000 })
    await page.goForward()
    await expect(page).toHaveURL((url) => url.pathname === "/")
    await expect(pack(page)).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(signed).toHaveLength(1)
    expect(chain.calls.sent).toBe(1)
  })

// If this breaks, a buyer who takes a few seconds to approve in the wallet loses the pack to the first stray Back.
test("after six seconds in the wallet, the first Back keeps the pack", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  control.signing = () => new Promise((resolve) => setTimeout(resolve, 6_000))
  await connectFromMarket(page)
  await button(page).click()
  await expect(pack(page)).toHaveAttribute("data-phase", "idle")
  const id = await pack(page).getAttribute("data-opening-id")
  await page.evaluate(() => history.back())
  await expect.poll(() => onPackEntry(page)).toBe(false)
  await expect(page).toHaveURL((url) => url.pathname === "/")
  await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
  await chain.settle()
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

const lateApprovalCases = {
  untouched: "the first Back keeps the pack",
  pressed: "a press refreshes the added entry",
  skipped: "skipping the added entry resumes the same pack",
} as const
for (const [input, outcome] of Object.entries(lateApprovalCases)) {
  // A delayed approval must still protect an opening. If the browser skips the entry, the same purchase must reopen.
  test(`after a late approval, ${outcome}`, async ({ page }) => {
    const { chain, signed, control } = await serve(page)
    control.signing = () => new Promise((resolve) => setTimeout(resolve, 10_500))
    await connectFromMarket(page)
    await button(page).click()
    await expect(pack(page)).toHaveAttribute("data-phase", "idle")
    const id = await pack(page).getAttribute("data-opening-id")
    if (input === "pressed") {
      const entry = () => page.evaluate(() => history.state?.lusterPack as number)
      const initial = await entry()
      await pack(page).getByRole("button", { name: "Open the pack" }).press("Enter")
      await expect.poll(entry).toBeGreaterThan(initial)
      await expect(pack(page)).toHaveAttribute("data-phase", "wait")
    }
    if (input === "skipped") {
      // Model browser UI traversal that passes over a history entry. Playwright's goBack visits it.
      await expect.poll(() => onPackEntry(page)).toBe(true)
      await page.evaluate(() => history.go(-2))
      await expect(page).toHaveURL((url) => url.pathname === "/market")
      await expect(pack(page)).toHaveCount(0)
      await chain.settle()
      await connect(page)
    } else {
      await page.goBack()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
      await chain.settle()
    }
    if (input !== "pressed") {
      await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
      await pack(page).getByRole("button", { name: "Skip" }).click()
    }
    await expect(page.locator(".result-card")).toBeVisible()
    await page.getByRole("button", { name: "Close", exact: true }).click()
    await page.goBack()
    await expect(page).toHaveURL((url) => url.pathname === "/market")
    expect(signed).toHaveLength(1)
    expect(chain.calls.sent).toBe(1)
  })
}

// If this breaks, opening a pack moves the buyer away from the part of Gacha they were reading.
for (const hash of ["", "#content"])
  test(`opening a pack keeps the page position ${hash ? "with #content" : "without a hash"}`, async ({
    page,
  }) => {
    const { chain, control } = await serve(page)
    const asked = Promise.withResolvers<void>()
    const answered = Promise.withResolvers<void>()
    control.signing = () => {
      asked.resolve()
      return answered.promise
    }
    await connectFromMarket(page, hash)
    await button(page).click()
    await asked.promise
    await page.evaluate(() => scrollTo(0, 350))
    const position = () => page.evaluate(() => scrollY)
    await expect.poll(position).toBe(350)
    answered.resolve()
    await expect(pack(page)).toBeVisible()
    await expect.poll(() => onPackEntry(page)).toBe(true)
    await chain.settle()
    await pack(page).getByRole("button", { name: "Skip" }).click()
    await expect(page.locator(".result-card")).toBeVisible()
    await expect.poll(() => onPackEntry(page)).toBe(false)
    await page.getByRole("button", { name: "Close", exact: true }).click()
    await expect(page.locator(".result-card")).toHaveCount(0)
    await expect.poll(position).toBe(350)
  })

// If this breaks, a buyer who reloads during the opening has to press Back twice to leave Gacha.
test("after a reload with the pack open, one Back still leaves Gacha", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await page.goto("/market?lang=en")
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await chain.settle()
  await expect.poll(() => onPackEntry(page)).toBe(true)
  const id = await pack(page).getAttribute("data-opening-id")
  await page.reload()
  await page.locator(".account button").click()
  await expect(pack(page)).toHaveAttribute("data-opening-id", id!)
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  await page.getByRole("button", { name: "Close", exact: true }).click()
  await expect(page.locator(".result-card")).toHaveCount(0)
  await expect.poll(() => onPackEntry(page)).toBe(false)
  await page.goBack()
  await expect(page).toHaveURL((url) => url.pathname === "/market")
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
    await savePurchases(page, buyer, [saved], [], {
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

test("Pulls leads back to a pack that could not show its result", async ({ page }) => {
  const { chain, signed } = await serve(page)
  await connect(page)
  await button(page).click()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await chain.settle()
  const pack = page.getByRole("dialog", { name: "Open your pack" })
  await expect(pack).toBeVisible()
  const id = await pack.getAttribute("data-opening-id")
  // The coin has arrived, and is saved with the pack still to open.
  await atStep(page, "ready")
  await pack.evaluate((dialog) => dialog.remove())

  await page.goto("/profile?lang=en&signer=injected")
  await page.locator(".account button").click()
  await page.getByText("Pulls", { exact: true }).click()
  await expect(page.locator("#p-pulls .rows li")).toHaveCount(1)
  await page.locator("#p-pulls").getByRole("link", { name: "Open the pack" }).click()
  await expect(pack).toHaveAttribute("data-opening-id", id!)
  await pack.getByRole("button", { name: "Skip" }).click()
  await expect(page.locator(".result-card")).toBeVisible()
  // The result is on the page before it is saved as seen.
  await expect
    .poll(() =>
      page.evaluate(() =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith("luster-draw:"))
          .some(([, value]) => JSON.parse(value).open),
      ),
    )
    .toBe(false)

  await page.goto("/?lang=en&signer=injected")
  await page.locator(".account button").click()
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
  await expect(pack).toHaveCount(0)
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

for (const state of ["verified", "mismatch", "unavailable"] as const) {
  test(`an older saved purchase opens its closed result with proof ${state}`, async ({ page }) => {
    const { chain, control, signed } = await serve(page)
    const saved = await chain.startLegacy(price)
    await chain.settle()
    await chain.claim(new PublicKey(chain.facts.treasury))
    await chain.close()
    const published = await restoreEcvrfProof(chain.connection, {
      ticket: new PublicKey(saved.ticket),
      purchaseSignature: saved.signature,
    })
    if (state === "mismatch") {
      published.admission.root = "00".repeat(32)
      control.proof = published
    } else if (state === "unavailable") {
      control.proof = published
    }
    await page.addInitScript(
      ({ key, record }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, record)
      },
      {
        key: ["luster-draw", clusters.devnet.programId, chain.buyer.toBase58()].join(":"),
        record: JSON.stringify({ open: saved, results: [], refunds: [] }),
      },
    )
    await connect(page)
    const opening = page.getByRole("dialog", { name: "Open your pack" })
    await opening.getByRole("button", { name: "Skip" }).click()
    const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
    await expect(result).toContainText("1/100")
    if (state === "verified") {
      control.forbiddenAccount = saved.ticket
    } else if (state === "mismatch") {
      const readTransaction = chain.transaction.bind(chain)
      chain.transaction = (signature) => {
        const tx = readTransaction(signature)
        return signature === saved.signature && tx?.meta
          ? { ...tx, meta: { ...tx.meta, logMessages: [] } }
          : tx
      }
    } else {
      chain.pruneHistory()
    }
    const copyReads = control.asked.proof ?? 0
    await result.getByText("Proof", { exact: true }).click()
    const line = {
      verified: "Draw calculation verified with Luster’s proof",
      mismatch: "Draw proof doesn’t match the purchase",
      unavailable: "Proof not verified. History unavailable",
    }[state]
    await expect(result.locator(".draw-checks")).toContainText(line)
    expect(control.forbiddenReads).toBe(0)
    expect(control.asked.proof ?? 0).toBe(copyReads + (state === "verified" ? 0 : 1))
    expect(signed).toHaveLength(0)
    expect(chain.calls.sent).toBe(0)
  })
}

test("an unread confirmed result keeps its receipt and recovers without a new signature", async ({
  page,
}) => {
  const { chain, control, signed } = await serve(page)
  const saved = await chain.startLegacy(price)
  await chain.settle()
  await chain.claim(new PublicKey(chain.facts.treasury))
  await chain.close()
  control.proof = await restoreEcvrfProof(chain.connection, {
    ticket: new PublicKey(saved.ticket),
    purchaseSignature: saved.signature,
  })
  const readTransaction = chain.transaction.bind(chain)
  chain.transaction = () => null
  chain.pass({ blocks: 200 })
  await page.addInitScript(
    ({ key, record }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, record)
    },
    {
      key: ["luster-draw", clusters.devnet.programId, chain.buyer.toBase58()].join(":"),
      record: JSON.stringify({ open: saved, results: [], refunds: [] }),
    },
  )
  await connect(page)
  const cost = action(page).locator(".network-cost dd")
  await expect(cost).toHaveText("—")
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(toast(page)).toContainText("Purchase confirmed. Result unavailable.")
  await expect(transaction(page)).toHaveAttribute("href", new RegExp(saved.signature))
  expect(signed).toHaveLength(0)
  await page.reload()
  await page.locator(".account button").click()
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await expect(toast(page).locator(".toast-title")).toHaveText(
    "Purchase confirmed. Result unavailable.",
  )
  await expect(toast(page).locator(".toast-detail")).toHaveText("Checking again won’t charge you.")
  await expect(cost).toHaveText("—")
  await expect(transaction(page)).toHaveAttribute("href", new RegExp(saved.signature))
  await atStep(page, "resultUnknown")
  await expect(page.getByRole("button", { name: "Draw again", exact: true })).toHaveCount(0)
  chain.transaction = readTransaction
  await toast(page).getByRole("button", { name: "Check again" }).click()
  await page
    .getByRole("dialog", { name: "Open your pack" })
    .getByRole("button", { name: "Skip" })
    .click()
  await expect(page.locator(".result-card")).toBeVisible()
  await expect(cost).toContainText("SOL")
  expect(signed).toHaveLength(0)
  expect(chain.calls.sent).toBe(0)
})

for (const stage of ["drawing", "result unavailable"] as const) {
  test(`reloading from a rejected legacy quote preserves an open purchase (${stage})`, async ({
    page,
  }) => {
    const { chain, signed } = await serve(page)
    await connect(page)
    let quotes = 0
    await page.route("**/api/gacha/quote", (route) => {
      quotes++
      return route.fulfill({ status: 409, json: { state: "reload", reason: "LegacyRequestId" } })
    })
    const looks = () =>
      button(page).evaluate((element) => [element.outerHTML, getComputedStyle(element).color])
    const before = await looks()
    await button(page).click()
    await atStep(page, "reload")
    await expect(toast(page).locator(".toast-title")).toHaveText("This page is out of date")
    await expect(toast(page).locator(".toast-detail")).toHaveText("No payment was made.")
    expect(await looks()).toEqual(before)
    await toast(page).getByRole("button", { name: "Close" }).click()
    await expect(toast(page)).toHaveCount(0)
    await button(page).click()
    await expect(toast(page).locator(".toast-title")).toHaveText("This page is out of date")
    expect(await looks()).toEqual(before)
    expect(quotes).toBe(1)

    // Another tab can save an open purchase while this one still shows the rejected quote.
    const saved = await chain.startLegacy(price)
    const unknown = stage === "result unavailable"
    if (unknown) {
      await chain.settle()
      await chain.claim(new PublicKey(chain.facts.treasury))
      await chain.close()
      chain.pruneHistory()
      chain.pass({ blocks: 200 })
    }
    const key = ["luster-draw", clusters.devnet.programId, chain.buyer.toBase58()].join(":")
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key,
      value: JSON.stringify({ open: { ...saved, confirmed: true }, results: [], refunds: [] }),
    })
    const navigated = page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame())
    await toast(page).getByRole("button", { name: "Reload this page" }).click()
    await navigated
    await page.locator(".account button").click()
    if (unknown) {
      await pack(page).getByRole("button", { name: "Skip" }).click()
      await expect(toast(page).locator(".toast-title")).toHaveText(
        "Purchase confirmed. Result unavailable.",
      )
      await expect(transaction(page)).toHaveAttribute("href", new RegExp(saved.signature))
    } else {
      await atStep(page, "drawing")
    }
    expect(
      await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).open.signature, key),
    ).toBe(saved.signature)
    expect(signed).toHaveLength(0)
    expect(chain.calls.sent).toBe(0)
  })
}

test("each press during a clock pause reads the intake again and asks for no wallet approval", async ({
  page,
}) => {
  const { chain, control, signed } = await serve(page)
  await connect(page)
  let quotes = 0
  await page.route("**/api/gacha/quote", (route) => {
    quotes++
    return route.fulfill({
      status: 503,
      json: { state: "stopped", reason: "QuoteTtlTooLong" },
    })
  })
  await button(page).click()
  await atStep(page, "clockPaused")
  await expect(button(page)).toHaveText("Draw now")
  await expect(toast(page).locator(".toast-title")).toHaveText(
    "Draws are paused because the network clock is behind.",
  )
  await expect(toast(page).locator(".toast-detail")).toHaveText(
    "You weren’t charged for the draw. Wait a moment, then draw again.",
  )
  const reads = control.asked.status ?? 0
  await button(page).click()
  await expect.poll(() => quotes).toBe(2)
  await atStep(page, "clockPaused")
  expect(control.asked.status).toBeGreaterThan(reads)
  await expect(toast(page)).toHaveCount(1)
  expect(signed).toHaveLength(0)
  expect(chain.calls.sent).toBe(0)
})

for (const limited of [0, 1, 2] as const) {
  test(`one press with ${limited} HTTP 429 responses before the quote`, async ({ page }) => {
    const { signed, control } = await serve(page)
    await connect(page)
    control.rateLimits.set("getLatestBlockhash", { remaining: limited, retryAfter: "1" })
    await button(page).click()
    await expect.poll(() => control.asked.getLatestBlockhash).toBeGreaterThanOrEqual(1)
    if (limited) {
      expect(control.asked.quote ?? 0).toBe(0)
      await press(page)
    }
    await atStep(page, limited === 2 ? "unreadable" : "drawing")
    expect({
      genesis: control.asked.getGenesisHash,
      config: control.asked.getAccountInfo,
      blockhash: control.asked.getLatestBlockhash,
      quotes: control.asked.quote ?? 0,
      approvals: signed.length,
      sends: control.asked.sendTransaction ?? 0,
    }).toEqual({
      genesis: 1,
      config: 1,
      blockhash: limited === 0 ? 1 : 2,
      quotes: limited === 2 ? 0 : 1,
      approvals: limited === 2 ? 0 : 1,
      sends: limited === 2 ? 0 : 1,
    })
    if (limited === 2) {
      await atStep(page, "ready")
      expect(control.asked.quote ?? 0).toBe(0)
    }
  })
}

test("a Retry-After hidden by CORS can recover from ten seconds of HTTP 429", async ({ page }) => {
  const { signed, control } = await serve(page)
  await connect(page)
  control.rateLimits.set("getLatestBlockhash", {
    remaining: 10,
    retryAfter: "10",
    exposeRetryAfter: false,
    forMs: 10_000,
  })
  const statuses: number[] = []
  page.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      response.request().postData()?.includes('"getLatestBlockhash"')
    )
      statuses.push(response.status())
  })
  await button(page).click()
  await expect.poll(() => statuses.slice(), { timeout: 5_000 }).toEqual([429, 429])
  await atStep(page, "preparing")
  expect(control.asked.quote ?? 0).toBe(0)
  await press(page)
  await atStep(page, "drawing")
  expect(statuses).toEqual([429, 429, 200])
  expect(control.asked.quote).toBe(1)
  expect(signed).toHaveLength(1)
  expect(control.asked.sendTransaction).toBe(1)
})

test("condition reads that exhaust their retry recover without another press", async ({ page }) => {
  const { signed, control } = await serve(page)
  await connect(page)
  await atStep(page, "ready")
  // Background account reads share this RPC method. Keep it limited until the press is resolved.
  control.rateLimits.set("getMultipleAccounts", { remaining: Infinity, retryAfter: "1" })
  await button(page).click()
  await atStep(page, "unreadable")
  control.rateLimits.delete("getMultipleAccounts")
  await atStep(page, "ready")
  expect(control.asked.quote ?? 0).toBe(0)
  expect(signed).toHaveLength(0)
  expect(control.asked.sendTransaction ?? 0).toBe(0)
})

for (const [limited, title] of [
  [1, "HTTP 429 once on the balance alone allows one purchase"],
  [Infinity, "HTTP 429 that stays on the balance stops before the quote"],
] as const)
  test(title, async ({ page }) => {
    const { signed, control } = await serve(page)
    await page.addInitScript(() => {
      document.addEventListener("luster-balance", () => {
        document.documentElement.dataset.initialBalance = "ready"
      })
    })
    await connect(page)
    await expect(page.locator("html")).toHaveAttribute("data-initial-balance", "ready")
    const readAt: number[] = []
    page.on("request", (request) => {
      if (request.method() === "POST" && request.postData()?.includes('"getBalance"'))
        readAt.push(performance.now())
    })
    control.rateLimits.set("getBalance", { remaining: limited, retryAfter: "2" })
    await button(page).click()
    if (limited === 1) await atStep(page, "drawing")
    else {
      await expect(toast(page)).toContainText("Can’t check now")
      await atStep(page, "ready")
      await expect(page.getByRole("dialog", { name: "Add SOL" })).toHaveCount(0)
    }
    expect(readAt).toHaveLength(2)
    // Retry-After, not the shorter wait for other failures.
    expect(readAt[1]! - readAt[0]!).toBeGreaterThan(1_500)
    const times = limited === 1 ? 1 : 0
    expect(control.asked.quote ?? 0).toBe(times)
    expect(signed).toHaveLength(times)
    expect(control.asked.sendTransaction ?? 0).toBe(times)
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
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))
      await expect(page.locator("#m-left")).toHaveText("—")
      await button(page).press("Enter")
      await expect.poll(() => chain.calls.sent).toBe(1)
      await expect(button(page)).toHaveText("Draw now")
      let refreshed = false
      const refresh = page.waitForRequest((request) => {
        refreshed ||= request.url().includes("/api/v3/refresh?")
        return refreshed
      })
      // The wait for the next read starts when this one is back. The paused clock ends only a wait that has started.
      await atStep(page, "drawing")
      await chain.settle()
      await page.clock.runFor(3_000)
      // A save keeps its lock for SHARE_MS of the paused clock, and the refresh waits for the saves before it.
      await expect
        .poll(async () => {
          const saving = await page.evaluate(async () =>
            (await navigator.locks.query()).held?.some(({ name }) => name?.endsWith(":update")),
          )
          if (saving) await page.clock.runFor(SHARE_MS)
          return refreshed
        })
        .toBe(true)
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
  }) => {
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
    await button(page).click()
    await atStep(page, "drawing")
    draw = await chain.settle()
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toBeVisible()
    await expect.poll(() => requests).toBe(1)
    await expect.poll(() => !!earlierRequest).toBe(true)
    await pack.getByRole("button", { name: "Skip" }).click()
    await expect(page.locator(".result-card")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.locator("#m-left")).toHaveText("99/100", { timeout: 20_000 })
    await expect(page.locator("#m-recent > li:not([aria-hidden])")).toHaveCount(1)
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

test("two tabs that save at the same time keep the new purchase and the proof of an earlier coin", async ({
  page,
}) => {
  const { chain, signed } = await serve(page)
  const buyer = chain.buyer.toBase58()
  const hash = Buffer.alloc(32, 6)
  const coin = savedPurchase(buyer, { blockValue: bs58.encode(hash), check: undefined })
  const recent = Buffer.alloc(8 + 512 * 40)
  recent.writeBigUInt64LE(1n, 0)
  recent.writeBigUInt64LE(BigInt(coin.slot), 8)
  hash.copy(recent, 16)
  const { key } = purchaseRecord(
    { getItem: () => null, setItem() {} },
    { program: clusters.devnet.programId, buyer },
  )

  // The first tab has its signature, and gets it once both tabs may save. It marks that it sent something.
  await page.addInitScript(() => {
    if (window !== window.top) return
    const fetch = window.fetch.bind(window)
    Object.defineProperty(window, "fetch", {
      writable: true,
      value(resource: RequestInfo | URL, init?: RequestInit) {
        if (typeof init?.body === "string" && init.body.includes('"sendTransaction"'))
          document.documentElement.dataset.testSent = "yes"
        return fetch(resource, init)
      },
    })
    const sign = window.__lusterTestSign.bind(window)
    window.__lusterTestSign = async (transaction) => {
      const save = new Promise((resolve) =>
        new BroadcastChannel("test-save").addEventListener("message", resolve, { once: true }),
      )
      const bytes = await sign(transaction)
      document.documentElement.dataset.testSigned = "yes"
      await save
      return bytes
    }
  })
  await connect(page)
  await button(page).click()
  await expect(page.locator("html")).toHaveAttribute("data-test-signed", "yes")

  // From here the tabs only wait for each other. A slow test runner cannot use up the wait for the lock.
  const before = page.evaluate(
    async ({ key, name }) => {
      await new Promise((resolve, reject) => {
        new BroadcastChannel("test-ready").addEventListener("message", resolve, { once: true })
        setTimeout(() => reject(new Error("The second tab got no block values")), 60_000)
      })
      return navigator.locks.request(name, async () => {
        new BroadcastChannel("test-save").postMessage("")
        const waiting = async () =>
          (await navigator.locks.query()).pending?.filter((lock) => lock.name === name).length
        // Shorter than the pages wait for the lock.
        const end = performance.now() + 4_000
        while ((await waiting()) !== 2) {
          if (performance.now() > end) throw new Error("The two tabs did not both ask to save")
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        return {
          saved: localStorage.getItem(key),
          sent: document.documentElement.dataset.testSent,
        }
      })
    },
    { key, name: key + ":update" },
  )

  // The second one has the answers of two providers about the block value of an earlier coin.
  const checking = await page.context().newPage()
  await serve(checking, chain)
  await savePurchases(checking, buyer, [coin])
  await checking.addInitScript((account) => {
    if (window !== window.top) return
    const fetch = window.fetch.bind(window)
    const save = new Promise((resolve) =>
      new BroadcastChannel("test-save").addEventListener("message", resolve, { once: true }),
    )
    let answers = 0
    Object.defineProperty(window, "fetch", {
      async value(resource: RequestInfo | URL, init?: RequestInit) {
        const response = await fetch(resource, init)
        if (typeof init?.body !== "string" || !init.body.includes(account)) return response
        if (++answers === 2) new BroadcastChannel("test-ready").postMessage("")
        await save
        return response
      },
    })
  }, SYSVAR_SLOT_HASHES_PUBKEY.toBase58())
  await checking.route(/api\.devnet\.solana\.com|onfinality\.io/, async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    if (method !== "getAccountInfo" || params[0] !== SYSVAR_SLOT_HASHES_PUBKEY.toBase58())
      return route.fallback()
    const value = {
      owner: "Sysvar1111111111111111111111111111111111111",
      data: [recent.toString("base64"), "base64"],
      executable: false,
      lamports: 1,
      rentEpoch: 0,
      space: recent.length,
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id, result: { context: { slot: coin.slot + 40 }, value } },
    })
  })
  await connect(checking)

  // Both waited behind the lock. Neither had saved anything, and the purchase was not sent before it was saved.
  const { saved: unchanged, sent } = await before
  expect(JSON.parse(unchanged!)).toEqual({ results: [coin], refunds: [] })
  expect(sent).toBeUndefined()
  await expect.poll(() => chain.calls.sent).toBe(1)
  await expect(page.locator("html")).toHaveAttribute("data-test-sent", "yes")
  await atStep(page, "drawing")
  const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key)
  await expect.poll(async () => (await saved()).results[0].check).toEqual({ kind: "matched" })
  expect((await saved()).open).toMatchObject({ paid: price })
  expect(signed).toHaveLength(1)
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
  // Once the cost can be read again, the next press stops before the wallet because the balance never answers.
  control.silent.clear()
  await atStep(page, "ready")
  control.silent.add("getBalance")
  await press(page)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready", { timeout: 15_000 })
  await expect(toast(page)).toContainText("Can’t check now")
  await expect(toast(page)).toHaveCount(1)
  await expect(toast(page)).toContainText("You weren’t charged for the draw.")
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

const devnetTitle = "You weren’t charged for the draw"
const devnetDetail =
  "Luster runs on Solana Devnet. If your wallet shows insufficient SOL, switch it to Devnet. If it has no Devnet option, sign in with email instead (this uses a separate account)."

test("an external signing failure stays until dismissed, retried, left, or signed out", async ({
  page,
}) => {
  const { chain, control } = await serve(page)
  await connect(page)
  const notice = toast(page).getByRole("status")
  async function expectNotice() {
    await expect(toast(page)).toHaveCount(1)
    await expect(notice.getByText(devnetTitle, { exact: true })).toBeVisible()
    await expect(notice.getByText(devnetDetail, { exact: true })).toBeVisible()
    await expect(spoken(page)).toBeEmpty()
    await expect(button(page)).toHaveText("Draw now")
    expect(chain.calls.sent).toBe(0)
  }

  control.decline = true
  await button(page).click()
  await expectNotice()
  // A timed toast would disappear by now.
  await page.waitForTimeout(15_000)
  await expectNotice()
  await toast(page).getByRole("button", { name: "Close" }).click()
  await expect(toast(page)).toHaveCount(0)

  control.decline = false
  control.signing = async () => {
    throw new Error("Wallet cannot complete the request.")
  }
  await button(page).click()
  await expectNotice()

  const asked = Promise.withResolvers<void>()
  const refusal = Promise.withResolvers<void>()
  control.signing = () => {
    asked.resolve()
    return refusal.promise
  }
  await button(page).click()
  await asked.promise
  await expect(toast(page)).toHaveCount(0)
  refusal.reject(new Error("Wallet cannot complete the request."))
  await expectNotice()

  const tab = (path: string) => page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  await tab("/market").click()
  await expect(page).toHaveURL((url) => url.pathname === "/market")
  await expect(toast(page)).toHaveCount(0)
  await tab("/").click()
  await expect(button(page)).toHaveText("Draw now")
  await button(page).click()
  await expectNotice()
  await page.locator(".account-trigger").click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(toast(page)).toHaveCount(0)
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
      testDrawAudio: () => ({
        states: contexts.map((context) => context.state).filter((state) => state !== "closed"),
        suspends,
      }),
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
  await atStep(page, "ready")
  await expect(toast(page)).toContainText(devnetTitle)
  await expect(spoken(page)).toBeEmpty()
  await expect(button(page)).toHaveText("Draw now")
  expect(chain.calls.sent).toBe(0)
  await expect.poll(audio).toEqual({ states: ["suspended"], suspends: 1 })
  control.decline = false
  chain.network.send = 7005
  await button(page).click()
  await expect(toast(page)).toContainText("A network fee may have been charged.")
  await expect(toast(page)).toHaveCount(1)
  await expect.poll(audio).toEqual({ states: ["suspended"], suspends: 2 })
  await page.waitForTimeout(1_000)
  expect(signed).toHaveLength(1)
})

/** Signs in by email with the wallet Privy made. The fee then goes up at each press, so Privy asks to confirm. */
async function confirmByEmail(page: Page, baseURL: string | undefined) {
  const { chain } = await serve(page)
  const service = { signatures: 0, fails: false }
  await servePrivy(page, chain.wallet.publicKey, {
    baseURL,
    embedded: (unsigned) => {
      service.signatures++
      const transaction = Transaction.from(Buffer.from(unsigned, "base64"))
      transaction.partialSign(chain.wallet)
      return transaction.serialize().toString("base64")
    },
  })
  await page.route("https://auth.privy.io/api/v1/wallets/*/rpc", (route) =>
    service.fails && route.request().method() === "POST"
      ? route.fulfill({
          status: 500,
          headers: {
            "access-control-allow-origin": new URL(page.url()).origin,
            "access-control-allow-credentials": "true",
          },
          json: { error: "Signing failed" },
        })
      : route.fallback(),
  )
  let rent = RENT_PER_BYTE
  let blockhashes = 0
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    const { id, method, params } = route.request().postDataJSON()
    const answer = (result: unknown) => route.fulfill({ json: { jsonrpc: "2.0", id, result } })
    if (method === "getMinimumBalanceForRentExemption")
      return answer((Number(params[0]) + 128) * rent)
    // A real chain has moved on by the next read. Privy's Retry reads it again too.
    if (method === "getLatestBlockhash")
      return answer({
        context: { slot: 1 },
        value: {
          ...(await chain.rpc.getLatestBlockhash()),
          blockhash: bs58.encode(Buffer.alloc(32, ++blockhashes)),
        },
      })
    // Privy's screen reads the network fee itself.
    if (method === "getFeeForMessage") return answer({ context: { slot: 1 }, value: 5_000 })
    return route.fallback()
  })
  const modal = page.locator("#privy-modal-content")
  await page.goto("/?lang=en")
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await modal.locator("input[type=email]").fill("buyer@example.com")
  await page.keyboard.press("Enter")
  await modal.locator("input[name=code-0]").click()
  await page.keyboard.type("123456")
  await expect(page.locator(".account-trigger")).toBeVisible()
  await expect(modal).toHaveCount(0)
  await expect(action(page).locator(".network-cost dd")).toHaveText(/^≈0\.\d+ SOL$/)
  const approve = modal.getByRole("button", { name: "Approve" })
  return {
    chain,
    service,
    modal,
    approve,
    draw: async () => {
      rent *= 2
      await button(page).click()
      await expect(approve).toBeEnabled()
    },
  }
}

test("closing the confirmation is not a failure, and a press after the fee rises again asks to confirm again", async ({
  page,
  baseURL,
}) => {
  const { chain, service, modal, approve, draw } = await confirmByEmail(page, baseURL)
  const close = modal.getByRole("button", { name: "close modal" })
  for (const leave of [
    () => close.click(),
    () => page.keyboard.press("Escape"),
    () => page.mouse.click(5, 5),
  ]) {
    await draw()
    await leave()
    await expect(spoken(page)).toHaveText("Signature cancelled. Nothing was sent.")
    await expect(modal).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)
    await expect(button(page)).toHaveText("Draw now")
    await expect(button(page)).toBeEnabled()
    expect([service.signatures, chain.calls.sent]).toEqual([0, 0])
  }
  await draw()
  expect(service.signatures).toBe(0)
  await approve.click()
  await expect(modal).toContainText("Transaction signed!")
  await close.click()
  await expect.poll(() => chain.calls.sent).toBe(1)
})

test("a signature that failed in the confirmation still tells the buyer after it is closed", async ({
  page,
  baseURL,
}) => {
  const { chain, service, modal, approve, draw } = await confirmByEmail(page, baseURL)
  service.fails = true
  await draw()
  await approve.click()
  await expect(modal.getByRole("button", { name: /retry/i })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(toast(page)).toContainText("Can’t check now")
  await expect(toast(page)).toContainText("You weren’t charged for the draw.")
  expect(chain.calls.sent).toBe(0)
})

test("a Retry that signs in the confirmation tells the buyer to draw again, and the next press buys once", async ({
  page,
  baseURL,
}) => {
  const { chain, service, modal, approve, draw } = await confirmByEmail(page, baseURL)
  const signedAndClosed = async () => {
    await approve.click()
    await expect(modal).toContainText("Transaction signed!")
    await modal.getByRole("button", { name: "close modal" }).click()
    await expect(modal).toHaveCount(0)
  }
  service.fails = true
  await draw()
  await approve.click()
  const retry = modal.getByRole("button", { name: "Retry transaction" })
  await expect(retry).toBeVisible()
  service.fails = false
  await retry.click()
  await signedAndClosed()
  await expect(toast(page)).toContainText("You weren’t charged for the draw")
  await expect(toast(page)).toContainText("The purchase didn’t go through. You can draw again.")
  await expect(button(page)).toHaveText("Draw now")
  await expect(button(page)).toBeEnabled()
  expect([service.signatures, chain.calls.sent]).toEqual([1, 0])

  await draw()
  await expect(toast(page)).toHaveCount(0)
  await signedAndClosed()
  await atStep(page, "drawing")
  expect([service.signatures, chain.calls.sent]).toEqual([2, 1])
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

/** Holds the script that reads and starts purchases until `fail`, which ends that load as a dropped connection. */
async function holdPurchaseScript(page: Page) {
  const requested = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<void>()
  let failing = true
  let loaded = 0
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    if (!body.includes("The RPC is on another network")) return route.fulfill({ response, body })
    if (!failing) {
      loaded++
      return route.fulfill({ response, body })
    }
    requested.resolve()
    await failed.promise
    return route.abort()
  })
  return {
    requested: requested.promise,
    fail: () => failed.resolve(),
    recover: () => (failing = false),
    loaded: () => loaded,
  }
}

test("after a failed load is read again, only a new press starts a purchase", async ({ page }) => {
  const { signed, control } = await serve(page)
  const script = await holdPurchaseScript(page)
  await page.goto("/?lang=en&signer=injected")
  await expect(action(page).locator(".network-cost .sk")).toHaveCount(0)
  await page.locator(".account button").click()
  await expect(page.locator(".account-trigger")).toBeVisible()
  await script.requested
  const pressedAt = Date.now()
  await button(page).click()
  script.fail()
  await expect(toast(page)).toContainText("Can’t check now")
  await expect(toast(page).getByRole("button", { name: "Check again" })).toHaveCount(0)
  await expect(button(page)).toHaveText("Draw now")
  expect(signed).toHaveLength(0)

  // Coming back to Gacha reads everything again without a press.
  script.recover()
  const tab = (path: string) => page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  await tab("/market").click()
  await expect(page).toHaveURL((url) => url.pathname === "/market")
  await tab("/").click()
  await expect.poll(script.loaded).toBeGreaterThan(0)
  expect(Date.now() - pressedAt).toBeLessThan(30_000)
  // Three more reads of the intake with the draw on offer, or a request for a signature, whichever comes first.
  const reads = control.asked.status ?? 0
  await expect.poll(() => signed.length > 0 || (control.asked.status ?? 0) >= reads + 3).toBe(true)
  expect(signed, "signature requests without a new press").toHaveLength(0)
  await expect(action(page).locator(".network-cost dd")).toContainText("SOL")
  await expect(button(page)).toHaveText("Draw now")
  await atStep(page, "ready")
  await button(page).click()
  await expect.poll(() => signed.length).toBe(1)
  await atStep(page, "drawing")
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

async function externalDrawDeposit(page: Page) {
  const sheet = page.getByRole("dialog", { name: "Add SOL" })
  await expect(sheet).toContainText("The network selected in your wallet is unconfirmed.")
  await expect(sheet.getByRole("link", { name: "Check connection in Profile" })).toBeVisible()
  await expect(sheet.locator("code, details, canvas, input, a[href^='solana:']")).toHaveCount(0)
  await expect(sheet.getByRole("button", { name: "Copy address" })).toHaveCount(0)
  return sheet
}

test("one lamport short stops an external wallet until the buyer presses Draw again", async ({
  page,
}) => {
  const { chain, signed, control } = await serve(page)
  const cost = (381 + 505 + 2 * 128) * RENT_PER_BYTE + 10_002
  const needed = balanceForDraw(price, { cost, reserve: 128 * RENT_PER_BYTE })
  control.balance = needed - 1
  await connect(page)
  await button(page).click()
  const sheet = await externalDrawDeposit(page)
  expect(signed).toHaveLength(0)
  // The balance changes while the sheet is open. Only a new draw can use it.
  control.balance = needed
  await expect(sheet.getByRole("button", { name: "Close", exact: true })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(sheet.getByRole("link", { name: "Check connection in Profile" })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(sheet.getByRole("button", { name: "Check balance" })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(sheet.getByRole("button", { name: "Back to draw", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(sheet).toHaveCount(0)
  await expect(button(page)).toBeFocused()
  await expect(button(page)).toHaveText("Draw now")
  expect(control.asked.quote ?? 0).toBe(0)
  expect(control.asked.getLatestBlockhash ?? 0).toBe(0)
  expect(signed).toHaveLength(0)
  expect(chain.calls.sent).toBe(0)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  expect(signed).toHaveLength(1)
})

test("opening Add SOL from the menu ends a pending draw", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await connect(page)
  const waiting = Promise.withResolvers<void>()
  control.waitForBalance = waiting.promise
  const balanceReads = control.asked.getBalance ?? 0
  const sheet = page.getByRole("dialog", { name: "Add SOL" })

  try {
    await button(page).click()
    await atStep(page, "preparing")
    await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(balanceReads)
    await page.locator(".account-trigger").click()
    await page.getByRole("menuitem", { name: "Add SOL" }).click()
    await expect(sheet).toBeVisible()
  } finally {
    waiting.resolve()
  }

  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready", { timeout: 5_000 })
  expect(control.asked.quote ?? 0).toBe(0)
  expect(signed).toHaveLength(0)
  expect(chain.calls.sent).toBe(0)

  await sheet.getByRole("button", { name: "Back to page" }).click()
  await expect(sheet).toHaveCount(0)
  await button(page).click()
  await atStep(page, "drawing")
  expect(control.asked.quote).toBe(1)
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
})

test("one Draw now press during Add SOL exit works after Draw again", async ({ page }) => {
  const { chain, signed, control } = await serve(page)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await connect(page)
  await button(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing")
  await chain.settle()
  await page.getByRole("button", { name: "Skip", exact: true }).click()

  const blockhashes = control.asked.getLatestBlockhash
  control.balance = 0
  await page.getByRole("button", { name: "Draw again", exact: true }).click()
  const deposit = await externalDrawDeposit(page)
  await expect(deposit).toHaveCSS("opacity", "1")
  const target = (await button(page).boundingBox())!

  control.balance = 1_000_000_000
  // Give a trusted press a full exit transition to reach the backdrop under test.
  await page.addStyleTag({
    content: "dialog.sheet[data-closing] { transition-duration: 1s !important }",
  })
  await page.keyboard.press("Escape")
  await expect(deposit).toHaveAttribute("data-closing", "")
  expect(control.asked.quote).toBe(1)
  expect(control.asked.getLatestBlockhash).toBe(blockhashes)
  expect(signed).toHaveLength(1)
  expect(chain.calls.sent).toBe(1)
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
  await page.reload()
  await page.locator(".account button").click()
  await pack.getByRole("button", { name: "Skip", exact: true }).click()
  await atStep(page, "resultUnknown")
  await expect(toast(page)).toContainText("We can’t confirm the result yet")
  await expect(toast(page)).toHaveCount(1)
  await expect(transaction(page)).toHaveAttribute("href", purchase!)
  await expect(action(page).locator(".network-cost dd")).toHaveText("—")
  control.unreadable = false
  await toast(page).getByRole("button", { name: "Check again" }).click()
  await expect(pack).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "drawing", { timeout: 60_000 })
  await expect(toast(page)).toHaveCount(0)
  expect(purchase).toMatch(/\/tx\//)
  expect(signed).toHaveLength(1)
  expect(control.asked.sendTransaction).toBe(1)
  expect(control.asked.quote).toBe(1)
})

test("HTTP 429 on send keeps the same purchase for checking and does not send again", async ({
  page,
}) => {
  const { signed, control } = await serve(page)
  await connect(page)
  control.rateLimits.set("sendTransaction", { remaining: 10, retryAfter: "0" })
  control.rateLimits.set("getSignatureStatuses", { remaining: 10, retryAfter: "0" })
  await button(page).click()
  await pack(page).getByRole("button", { name: "Skip" }).click()
  await atStep(page, "resultUnknown")
  const purchase = await transaction(page).getAttribute("href")
  expect(purchase).toMatch(/\/tx\//)
  await toast(page).getByRole("button", { name: "Check again" }).click()
  await expect(pack(page)).toBeVisible()
  await atStep(page, "resultUnknown")
  await expect(transaction(page)).toHaveAttribute("href", purchase!)
  expect(signed).toHaveLength(1)
  expect(control.asked.sendTransaction).toBe(1)
  expect(control.asked.quote).toBe(1)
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
