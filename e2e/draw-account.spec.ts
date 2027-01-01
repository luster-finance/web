import { expect, type Locator, type Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import { drawAccountKey, drawIntentKey, tabAccountKey } from "../src/edition/draw-intent"
import { UPDATE_WAIT_MS } from "../src/gacha/purchase-record"
import { testChain } from "../tests/purchase-fixture"
import { expectCoinOwnership } from "./coin-ownership"
import { price, serve } from "./draw-chain"
import type { FixtureAccount } from "./fixtures/draw-account/provider"
import { markDocument } from "./same-document"
import { purchaseKey, savedPurchase, savePurchases } from "./saved-purchase"
import { test } from "./test"

test.skip(!process.env.DRAW_ACCOUNT_E2E, "Requires the local draw-account fixture build")

const a = testChain().buyer
const b = testChain().buyer
const alice = { id: "alice", address: a.toBase58() }
const bob = { id: "bob", address: b.toBase58() }
const changedWallet = { ...alice, address: bob.address }
const account = (page: Page) => page.locator(".account-trigger")
const signIn = (page: Page) => page.locator(".account .sign-in")
const action = (page: Page) => page.locator("#m-action")
const panel = (page: Page) => page.locator("#m-action > button")

async function installSession(
  page: Page,
  initial: FixtureAccount | null,
  next: FixtureAccount | null,
) {
  const calls = {
    logins: 0,
    signatures: [] as { address: string }[],
  }
  await page.exposeFunction("drawAccountLogin", () => ++calls.logins)
  await page.exposeFunction("drawAccountSign", (entry: (typeof calls.signatures)[number]) =>
    calls.signatures.push(entry),
  )
  await page.addInitScript(
    ({ initial, next }) => {
      if (window !== window.top) return
      if (!sessionStorage.getItem("draw-account-test-seeded")) {
        sessionStorage.setItem("draw-account-test-seeded", "1")
        localStorage.setItem("privy:draw-account-fixture", JSON.stringify(initial))
        sessionStorage.setItem("draw-account-next", JSON.stringify(next))
      }
      const browser = window as typeof window & {
        drawAccountLogin(): void
        drawAccountSign(entry: unknown): void
      }
      window.addEventListener("draw-account-test-login", () => browser.drawAccountLogin())
      window.addEventListener("draw-account-test-sign", (event) =>
        browser.drawAccountSign((event as CustomEvent).detail),
      )
    },
    { initial, next },
  )
  return calls
}

async function holdGacha(page: Page) {
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("lang") === "en",
    async (route) => {
      await release.promise
      await route.continue().catch(() => {})
    },
  )
  return release.resolve
}

async function leaveAccount(page: Page) {
  await account(page).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(signIn(page)).toBeVisible()
}

async function changeWallet(page: Page, next: FixtureAccount | null) {
  await page.evaluate((next) => {
    localStorage.setItem("privy:draw-account-fixture", JSON.stringify(next))
    window.dispatchEvent(new Event("draw-account-test-changed"))
  }, next)
}

const drawLink = (page: Page) => page.locator("#content a[data-free-draw]").first()

for (const owned of [false, true])
  test(`a signed-in visitor sees ${owned ? "their coin" : "a coin in the pool"} without a draw action`, async ({
    page,
    isMobile,
  }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    const resolveOwner = Promise.withResolvers<void>()
    await page.route("**/api/v3/assets/10", async (route) => {
      await resolveOwner.promise
      await route.fulfill({
        json: {
          pool: "pool",
          index: { indexedAt: 1 },
          asset: { serial: 10, id: "coin", minted: true, inEscrow: !owned, owner: alice.address },
          history: [],
        },
      })
    })
    try {
      await page.goto(owned ? "/coins/10?lang=en" : "/market?lang=en")
      await expect(account(page)).toBeVisible()
      resolveOwner.resolve()
      if (!owned) {
        const card = page.locator('.market-catalog a.prize[data-serial="10"]')
        if (isMobile) await card.tap()
        else await card.click()
      }
      await expect(page).toHaveURL("/coins/10?lang=en")
      const detail = page.locator("#coin-page")
      await expect(detail.getByRole("heading", { level: 1 })).toHaveText("Korvia Owl")
      await expectCoinOwnership(detail, owned ? "Yours" : "In the pool")
      await expect(detail.getByRole("link", { name: "Draw now", includeHidden: true })).toHaveCount(
        0,
      )
      await expect(
        detail.getByRole("button", { name: "Draw now", includeHidden: true }),
      ).toHaveCount(0)
      await page.getByRole("main").getByRole("link", { name: "← Market" }).click()
      await expect(page).toHaveURL("/market?lang=en")
      await expect(drawLink(page)).toBeVisible()
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
    } finally {
      resolveOwner.resolve()
    }
  })

for (const from of ["/market", "/profile"]) {
  for (const change of ["sign-out", "sign-in-b", "change-wallet", "sign-in-a", "stay"] as const)
    test(`a press from ${from} uses the session at the press (${change})`, async ({ page }) => {
      const next = change === "sign-in-b" ? bob : change === "sign-in-a" ? alice : null
      const signingAddress = change === "sign-in-b" || change === "change-wallet" ? b : a
      const { chain, control } = await serve(page, testChain({ buyer: signingAddress }))
      const calls = await installSession(page, alice, next)
      const resume = await holdGacha(page)
      try {
        await page.goto(from + "?lang=en")
        await expect(account(page)).toBeVisible()
        const link = drawLink(page)
        await expect(link).toBeVisible()
        await link.click({ noWaitAfter: true })
        if (change === "change-wallet") await changeWallet(page, changedWallet)
        else if (change !== "stay") {
          await leaveAccount(page)
          if (next) {
            await signIn(page).click()
            await expect(account(page)).toBeVisible()
            await expect.poll(() => calls.logins).toBe(1)
          }
        }
        resume()
        await expect(page).toHaveURL((url) => url.pathname === "/")
        if (change !== "stay") {
          await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
          await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
          expect(calls.logins).toBe(next ? 1 : 0)
          expect(control.quoted).toHaveLength(0)
          expect(calls.signatures).toHaveLength(0)
          if (change !== "sign-in-b") return
          await panel(page).click()
        }
        await expect.poll(() => calls.signatures.length).toBe(1)
        expect(calls.signatures[0]?.address).toBe(signingAddress.toBase58())
        expect(control.quoted).toEqual([BigInt(price)])
        expect(chain.calls.sent).toBe(0)
      } finally {
        resume()
      }
    })

  if (from === "/profile") {
    test("a signed-out Profile asks the visitor to sign in before offering a draw", async ({
      page,
    }) => {
      const { control } = await serve(page, testChain({ buyer: a }))
      const calls = await installSession(page, null, alice)
      await page.goto("/profile?lang=en")
      const wallet = page.locator("#p-wallet")
      await expect(wallet.locator(".session-out")).toHaveCount(0)
      await expect(drawLink(page)).toBeHidden()
      await wallet.getByRole("button", { name: "Sign in", exact: true }).click()
      await expect(drawLink(page)).toBeVisible()
      expect(calls.logins).toBe(1)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
    })
  } else {
    test(`a signed-out press from ${from} continues once after sign-in`, async ({ page }) => {
      const { control } = await serve(page, testChain({ buyer: a }))
      const calls = await installSession(page, null, alice)
      await page.goto(from + "?lang=en")
      await expect(signIn(page)).toBeVisible()
      await drawLink(page).click()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      await expect.poll(() => calls.signatures.length).toBe(1)
      expect(calls.logins).toBe(1)
      expect(control.quoted).toEqual([BigInt(price)])
    })
  }
}

async function setLoading(page: Page, loading: boolean) {
  await page.evaluate((loading) => {
    if (loading) sessionStorage.setItem("draw-account-loading", "1")
    else sessionStorage.removeItem("draw-account-loading")
    window.dispatchEvent(new Event("draw-account-test-changed"))
  }, loading)
}

for (const from of ["/market", "/profile"])
  for (const [number, { next, signOut, reload }] of [
    { next: bob },
    { next: bob, signOut: true },
    { next: bob, reload: true },
    { next: alice, reload: true },
  ].entries()) {
    // A signed-out Profile has no draw link.
    if (from === "/profile" && signOut) continue
    test(`the sign-in session at ${from} (${number + 1})`, async ({ context, page }) => {
      const { chain, control } = await serve(page, testChain({ buyer: next === bob ? b : a }))
      const calls = await installSession(page, alice, null)
      await page.goto(from + "?lang=en")
      await expect(account(page)).toBeVisible()
      if (signOut) {
        await page.evaluate(() => {
          localStorage.setItem("privy:draw-account-fixture", "null")
          window.dispatchEvent(new Event("draw-account-test-changed"))
        })
        await expect(signIn(page)).toBeVisible()
      }
      const tab = await context.newPage()
      await serve(tab, testChain({ buyer: next === bob ? b : a }))
      await installSession(tab, next, null)
      await tab.goto("/market?lang=en")
      await expect(account(tab)).toBeVisible()
      await page.bringToFront()
      if (reload) {
        await page.evaluate(() => sessionStorage.setItem("draw-account-loading", "1"))
        await page.reload()
        await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
      } else await setLoading(page, true)
      await expect(page.locator("html")).toHaveAttribute("data-session", "unknown")
      await drawLink(page).click()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      // Gacha has started.
      await expect
        .poll(() => page.evaluate((key) => sessionStorage.getItem(key), drawIntentKey))
        .toBeNull()
      await setLoading(page, false)
      await expect(account(page)).toBeVisible()
      if (next === bob) {
        await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
        await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
        await expect(panel(page)).toBeEnabled()
        await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(0)
        expect(control.quoted).toHaveLength(0)
        expect(calls.signatures).toHaveLength(0)
        await panel(page).click()
      }
      await expect.poll(() => calls.signatures).toEqual([{ address: next.address }])
      if (next === bob)
        await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "hidden")
      expect(control.quoted).toEqual([BigInt(price)])
      expect(calls.logins).toBe(0)
      expect(chain.calls.sent).toBe(0)
    })
  }

for (const from of ["/", "/market"]) {
  for (const sameUser of [true, false])
    test(`a press from ${from} waits for its first wallet (${sameUser ? "same user" : "new user"})`, async ({
      page,
    }) => {
      const next = sameUser ? alice : bob
      const { control } = await serve(page, testChain({ buyer: sameUser ? a : b }))
      const calls = await installSession(page, { id: alice.id, address: null }, null)
      await page.goto(from + "?lang=en")
      await expect(account(page)).toBeVisible()
      await (from === "/" ? panel(page) : drawLink(page)).click()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      await changeWallet(page, next)
      await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
      if (!sameUser) {
        await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
        expect(calls.signatures).toHaveLength(0)
        expect(control.quoted).toHaveLength(0)
        await panel(page).click()
      }
      await expect.poll(() => calls.signatures).toEqual([{ address: next.address }])
      expect(control.quoted).toEqual([BigInt(price)])
    })
}

test("a press from Market stays with the first wallet while Gacha is loading", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: b }))
  const calls = await installSession(page, { id: alice.id, address: null }, null)
  const resume = await holdGacha(page)
  try {
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await drawLink(page).click({ noWaitAfter: true })
    await changeWallet(page, alice)
    await changeWallet(page, changedWallet)
    resume()
    await expect(page).toHaveURL("/?lang=en")
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
    await panel(page).click()
    await expect.poll(() => calls.signatures).toEqual([{ address: changedWallet.address }])
    expect(control.quoted).toEqual([BigInt(price)])
  } finally {
    resume()
  }
})

test("an expired Market press shows a notice after arriving at Gacha", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const resume = await holdGacha(page)
  try {
    await page.clock.install()
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await drawLink(page).click({ noWaitAfter: true })
    await page.clock.fastForward(30_001)
    resume()
    await expect(page).toHaveURL("/?lang=en")
    await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(1)
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
    await panel(page).click()
    await expect.poll(() => calls.signatures).toHaveLength(1)
  } finally {
    resume()
  }
})

test("Profile keeps the server's controls for the first wallet and none of them for the next", async ({
  page,
}) => {
  await serve(page, testChain({ buyer: a }))
  await installSession(page, alice, null)
  await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-session", "1"))
  await page.goto("/profile?lang=en")
  await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
  const wallet = page.locator("#p-wallet")
  const controls = wallet.locator(".wallet-actions .btn")
  const shown = (address: string) => wallet.locator(`.wallet-id a[href*="${address}"]`)
  await expect(controls).toHaveCount(2)
  const served = await controls.elementHandles()
  const connected = () => Promise.all(served.map((node) => node.evaluate((el) => el.isConnected)))
  await changeWallet(page, alice)
  await expect(shown(alice.address)).toBeVisible()
  expect(await connected()).toEqual([true, true])
  await changeWallet(page, changedWallet)
  await expect(shown(changedWallet.address)).toBeVisible()
  await expect(shown(alice.address)).toHaveCount(0)
  expect(await connected()).toEqual([false, false])
  await expect(controls).toHaveText(["Add SOL", "Draw now"])
  await expect(controls.first()).toBeEnabled()
})

test("a Market press before the buyer is ready only shows a notice at Gacha", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-session", "1"))
  await page.goto("/market?lang=en")
  // The page is running by now, so the press stays in this document. Only the buyer is still unknown.
  await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
  await drawLink(page).click()
  await expect(page).toHaveURL("/?lang=en")
  await changeWallet(page, alice)
  await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(1)
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
  await panel(page).click()
  await expect.poll(() => calls.signatures).toHaveLength(1)
})

test("a guest press does not use another wallet of the same newly signed-in buyer", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: b }))
  const calls = await installSession(page, null, alice)
  await page.addInitScript((replacement) => {
    sessionStorage.setItem("draw-account-replacement", JSON.stringify(replacement))
  }, changedWallet)
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect(account(page)).toBeVisible()
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(calls.signatures).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
  await panel(page).click()
  await expect.poll(() => calls.signatures).toEqual([{ address: changedWallet.address }])
})

test("a wallet login does not use another wallet while the extension is connecting", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: b }))
  const calls = await installSession(page, null, changedWallet)
  await page.addInitScript((address) => {
    sessionStorage.setItem("draw-account-authenticated-address", address)
  }, alice.address)
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect(account(page)).toBeVisible()
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(calls.signatures).toHaveLength(0)
  expect(control.quoted).toHaveLength(0)
  await panel(page).click()
  await expect.poll(() => calls.signatures).toEqual([{ address: changedWallet.address }])
})

test("a Solana login without a reported account waits for a new draw press", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: b }))
  const calls = await installSession(page, null, changedWallet)
  await page.addInitScript(() => sessionStorage.setItem("draw-account-authenticated-address", ""))
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect(account(page)).toBeVisible()
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
  await panel(page).click()
  await expect.poll(() => calls.signatures).toEqual([{ address: changedWallet.address }])
  expect(control.quoted).toEqual([BigInt(price)])
})

/** The router's requests for these pages, held until the returned function runs. */
async function holdPayload(page: Page, ...paths: string[]) {
  const held = Promise.withResolvers<void>()
  await page.route(
    (url) => paths.includes(url.pathname) && url.searchParams.has("_rsc"),
    async (route) => {
      await held.promise
      await route.continue().catch(() => {})
    },
  )
  return held.resolve
}

for (const { way, to, menu } of [
  { way: "Back", to: "/coins/10" },
  { way: "a link", to: "/profile" },
  { way: "the menu", to: "/market", menu: "/market" },
  { way: "the menu and then Back", to: "/coins/10", menu: "/market" },
])
  test(`leaving for another page by ${way} during the preparation asks for no signature`, async ({
    page,
  }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    await page.goto("/coins/10?lang=en")
    await expect(account(page)).toBeVisible()
    await page.locator(".brand").click()
    await expect(page).toHaveURL((url) => url.pathname === "/")
    // A new document has no copy of the page before it, so Back asks for that page.
    const show = await holdPayload(page, to, "/market")
    await page.reload()
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    const balance = Promise.withResolvers<void>()
    control.waitForBalance = balance.promise
    try {
      await panel(page).click()
      await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
      if (way === "Back") await page.goBack({ waitUntil: "commit" })
      else if (menu) await page.locator(`#main-navigation a[data-locale-path="${menu}"]`).click()
      else {
        await account(page).click()
        await page.getByRole("menuitem", { name: "Your coins" }).click()
      }
      const blockhashes = control.asked.getLatestBlockhash ?? 0
      balance.resolve()
      // The menu's press can be taken back, so its purchase waits. The others end theirs on the page still shown.
      if (menu)
        await expect.poll(() => control.asked.getLatestBlockhash ?? 0).toBeGreaterThan(blockhashes)
      if (way === "the menu and then Back") await page.goBack({ waitUntil: "commit" })
      if (menu !== to) await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      expect(calls.signatures).toHaveLength(0)
      show()
      await expect(page).toHaveURL((url) => url.pathname === to)
      await expect(action(page)).toHaveCount(0)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
    } finally {
      balance.resolve()
      show()
    }
  })

/** Gacha's own script, held until `release`. `shell` holds the page's other scripts as well. */
async function holdGachaScript(page: Page) {
  const gacha = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  const hold: { shell?: PromiseWithResolvers<void> } = {}
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    try {
      const response = await route.fetch()
      const body = await response.text()
      if (body.includes("m-recent") && body.includes("Recent pulls unavailable.")) {
        asked.resolve()
        await gacha.promise
      } else await hold.shell?.promise
      await route.fulfill({ response, body })
    } catch {
      // The page that asked for this script is gone.
    }
  })
  return { hold, asked: asked.promise, release: gacha.resolve }
}

for (const { from, signedIn, leave, back, early } of [
  { from: "/market", signedIn: true, leave: "the menu", back: "the menu" },
  { from: "/market", signedIn: false, leave: "Back", back: "Forward" },
  { from: "/profile", signedIn: true, leave: "Back", back: "the menu" },
  { from: "/market", signedIn: false, leave: "a coin", back: "the menu" },
  // Pressed before the page's scripts run, so Gacha opens as a new document.
  { from: "/profile", signedIn: true, leave: "the menu", back: "the menu", early: true },
])
  test(`Gacha waits for a new press after leaving by ${leave} and returning by ${back} (${early ? "early press" : "press"} from ${from}, signed ${signedIn ? "in" : "out"})`, async ({
    page,
  }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, signedIn ? alice : null, alice)
    const { hold, asked, release } = await holdGachaScript(page)
    const ready = () => expect(signedIn ? account(page) : signIn(page)).toBeVisible()
    const menu = (path: string) =>
      page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
    /** The press of a draw link that Gacha takes up when its script runs. */
    const linkPress = () => page.evaluate((key) => sessionStorage.getItem(key), drawIntentKey)
    // The held script keeps a new document from finishing, so this reads the address alone.
    const at = (path: RegExp) => expect.poll(() => new URL(page.url()).pathname).toMatch(path)
    try {
      await page.goto(from + "?lang=en")
      await ready()
      if (early) {
        hold.shell = Promise.withResolvers()
        await page.reload({ waitUntil: "commit" })
      }
      await drawLink(page).click({ noWaitAfter: true })
      await at(/^\/$/)
      hold.shell?.resolve()
      await asked
      await ready()
      expect(await linkPress()).not.toBeNull()

      if (leave === "Back") await page.goBack({ waitUntil: "commit" })
      else if (leave === "a coin") await page.locator(".pool a.prize").first().click()
      else await menu("/market")
      await at(leave === "Back" ? new RegExp(`^${from}$`) : /^\/(?:market|coins\/\d+)$/)
      await expect(action(page)).toHaveCount(0)

      if (back === "Forward") await page.goForward({ waitUntil: "commit" })
      else await menu("/")
      await at(/^\/$/)
      await expect(action(page)).toBeVisible()
      expect(await linkPress()).toBeNull()
      release()
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(calls.logins).toBe(0)

      await panel(page).click()
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      expect(control.quoted).toEqual([BigInt(price)])
      expect(calls.logins).toBe(signedIn ? 0 : 1)
    } finally {
      hold.shell?.resolve()
      release()
    }
  })

test("a menu press while an early draw press is on its way opens that menu page and draws nothing", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const { hold, release } = await holdGachaScript(page)
  release()
  await page.goto("/profile?lang=en")
  await expect(account(page)).toBeVisible()
  const shell = Promise.withResolvers<void>()
  hold.shell = shell
  await page.reload({ waitUntil: "commit" })
  await expect(drawLink(page)).toBeVisible()
  const menu = (path: string) => page.locator(`#main-navigation a[data-locale-path="${path}"]`)
  // Read before the page starts to leave, when it may answer nothing.
  const market = (await menu("/market").boundingBox())!
  const resume = await holdGacha(page)
  try {
    const gacha = page.waitForRequest((request) => new URL(request.url()).pathname === "/")
    await drawLink(page).click({ noWaitAfter: true })
    await gacha
    const asked = page.waitForRequest((request) => new URL(request.url()).pathname === "/market")
    await page.mouse.click(market.x + market.width / 2, market.y + market.height / 2)
    await asked
    resume()
    await expect.poll(() => new URL(page.url()).pathname).toBe("/market")
    shell.resolve()
    await expect(account(page)).toBeVisible()
    await menu("/").click()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
  } finally {
    resume()
    shell.resolve()
  }
})

test("a later menu press ends a draw before Gacha is ready", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const { hold, release } = await holdGachaScript(page)
  const scripts = Promise.withResolvers<void>()
  await page.goto("/profile?lang=en")
  await expect(account(page)).toBeVisible()
  hold.shell = scripts
  try {
    await drawLink(page).evaluate((link) => link.setAttribute("rel", "external"))
    await drawLink(page).click({ noWaitAfter: true })
    await expect(page).toHaveURL("/?lang=en")
    const pending = () =>
      page.evaluate((key) => sessionStorage.getItem(key) !== null, drawIntentKey)
    expect(await pending()).toBe(true)
    const menu = page.locator('#main-navigation a[data-locale-path="/market"]')
    await menu.evaluate((link) => {
      link.setAttribute("rel", "external")
      link.addEventListener("click", (event) => event.preventDefault(), { once: true })
    })
    await menu.click()
    expect(await pending()).toBe(false)
    scripts.resolve()
    release()
    await expect(account(page)).toBeVisible()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
  } finally {
    scripts.resolve()
    release()
  }
})

for (const entry of ["Profile", "the menu"])
  test(`opening Add SOL from ${entry} returns to a fresh draw`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const resume = await holdGacha(page)
    const sheet = page.getByRole("dialog", { name: "Add SOL", exact: true })
    try {
      await page.goto("/profile?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/profile")).toHaveText(/^≈0\.\d+ SOL$/)
      await expect(fee(page, "/profile").locator(".sk")).toHaveCount(0)
      await drawLink(page).click({ noWaitAfter: true })

      if (entry === "Profile") {
        await page.locator("#p-wallet").getByRole("button", { name: "Add SOL" }).click()
      } else {
        await account(page).click()
        await page.getByRole("menuitem", { name: "Add SOL" }).click()
      }
      await expect(sheet).toBeVisible()
      await sheet.getByRole("button", { name: "Back to page" }).click()
      await expect(sheet).toHaveCount(0)

      resume()
      await expect(page).toHaveURL("/?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
      await expect(fee(page, "/").locator(".sk")).toHaveCount(0)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await page.waitForTimeout(500)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)

      await panel(page).click()
      await expect.poll(() => calls.signatures.length).toBe(1)
      expect(control.quoted).toHaveLength(1)
      expect(chain.calls.sent).toBe(0)
    } finally {
      resume()
    }
  })

const depositSheet = (page: Page) => page.getByRole("dialog", { name: "Add SOL", exact: true })

async function openDepositFromAccount(page: Page) {
  await account(page).click()
  await page.getByRole("menuitem", { name: "Add SOL" }).click()
  await expect(depositSheet(page)).toBeVisible()
}

for (const [width, height] of [
  [1440, 960],
  [1440, 900],
  [390, 664],
]) {
  test(`deposit handoff: Gacha stays in place at ${width}×${height}`, async ({
    page,
    browserName,
  }, info) => {
    test.skip(browserName !== "chromium", "Replays the Chromium pointer path")
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: "no-preference" })
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    await page.goto("/?lang=en")
    const button = panel(page)
    await expect(account(page)).toBeVisible()
    await expect(button).toBeEnabled()
    await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
    await page.evaluate(() => document.fonts.ready.then(() => {}))

    const measure = () =>
      button.evaluate((draw) => {
        const root = document.documentElement
        const { x, y, width, height } = draw.getBoundingClientRect()
        return {
          innerWidth,
          clientWidth: root.clientWidth,
          layoutWidth: root.offsetWidth,
          scrollWidth: root.scrollWidth,
          scrollX,
          draw: { x, y, width, height },
        }
      })
    const before = await measure()
    const center = {
      x: before.draw.x + before.draw.width / 2,
      y: before.draw.y + before.draw.height / 2,
    }
    const samples = [{ phase: "before", ...before }]
    const record = async (phase: string) => {
      const geometry = await measure()
      samples.push({ phase, ...geometry })
      // Compare against the root's laid-out width. Chromium's viewport clientWidth can
      // include the gutter reserved by scrollbar-gutter: stable.
      expect.soft(geometry.scrollWidth, phase).toEqual(geometry.layoutWidth)
      expect.soft(geometry.scrollX, phase).toBe(0)
      expect.soft(geometry.draw, phase).toEqual(before.draw)
    }
    const clickAt = async (control: Locator) => {
      await expect(control).toBeVisible()
      const rect = (await control.boundingBox())!
      await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
    }
    const settleStage = () =>
      page
        .locator("#m-stage")
        .evaluate((stage) =>
          Promise.allSettled(
            stage.getAnimations({ subtree: true }).map((motion) => motion.finished),
          ),
        )

    const balance = Promise.withResolvers<void>()
    const reads = control.asked.getBalance ?? 0
    control.waitForBalance = balance.promise
    try {
      await page.mouse.click(center.x, center.y)
      await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(reads)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
      await settleStage()
      await record("preparing")

      await clickAt(account(page))
      const addSol = page.getByRole("menuitem", { name: "Add SOL", exact: true })
      await addSol.evaluate((row) =>
        Promise.allSettled(
          row
            .closest("#account-menu-panel")!
            .getAnimations()
            .map((motion) => motion.finished),
        ),
      )
      await clickAt(addSol)
      await expect(depositSheet(page)).toBeVisible()
      await record("deposit open")
      await page.keyboard.press("Escape")
      await expect(depositSheet(page)).toHaveCount(0)
      await expect(account(page)).toBeFocused()
      await expect(button).toHaveText("Checking…")
      await expect(button).toBeDisabled()
      await record("checking after Escape")

      await page.mouse.move(center.x, center.y)
      await page.mouse.down()
      balance.resolve()
      await expect(button).toHaveText("Draw now")
      await expect(button).toBeEnabled()
      await page.mouse.up()
      await settleStage()
      await record("ready")
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)

      await page.mouse.click(center.x, center.y)
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      expect(control.quoted).toEqual([BigInt(price)])
      expect(chain.calls.sent).toBe(0)
    } finally {
      balance.resolve()
      await info.attach("pointer and viewport geometry", {
        body: JSON.stringify({ center, samples }, null, 2),
        contentType: "application/json",
      })
    }
  })
}

for (const entry of ["/", "/market", "/profile"]) {
  test(`deposit handoff from ${entry}: the first available draw works once`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    await page.goto(entry + "?lang=en")
    await expect(account(page)).toBeVisible()
    await expect(fee(page, entry)).toHaveText(/^≈0\.\d+ SOL$/)

    const balance = Promise.withResolvers<void>()
    const reads = control.asked.getBalance ?? 0
    control.waitForBalance = balance.promise
    try {
      if (entry === "/") await panel(page).click()
      else await drawLink(page).click()
      await expect(page).toHaveURL("/?lang=en")
      await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
      await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(reads)
      await page.evaluate(() => document.fonts.ready.then(() => {}))
      // Check the button's layout before deposit and through both labels.
      const drawPosition = () =>
        panel(page).evaluate((button: HTMLButtonElement) => ({
          left: button.offsetLeft,
          top: button.offsetTop,
          width: button.offsetWidth,
          height: button.offsetHeight,
        }))
      const before = await drawPosition()

      await openDepositFromAccount(page)
      await depositSheet(page).getByRole("button", { name: "Back to page" }).click()
      await expect(depositSheet(page)).toHaveCount(0)
      expect.soft(await panel(page).textContent()).toBe("Checking…")
      expect.soft(await panel(page).getAttribute("aria-disabled")).toBe("true")
      expect(await drawPosition()).toEqual(before)
      await panel(page).press("Enter")
      expect(control.quoted).toHaveLength(0)

      balance.resolve()
      await expect(panel(page)).toHaveText("Draw now")
      await expect(panel(page)).toBeEnabled()
      expect(await drawPosition()).toEqual(before)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      await panel(page).click()
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      expect(control.quoted).toEqual([BigInt(price)])
      expect(chain.calls.sent).toBe(0)
    } finally {
      balance.resolve()
    }
  })
}

for (const surface of ["page button", "fixed bar"] as const) {
  for (const input of ["pointer", "Space"] as const) {
    test(`deposit handoff: ${surface} discards a ${input} press started while checking`, async ({
      page,
    }) => {
      const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
      const calls = await installSession(page, alice, null)
      if (surface === "fixed bar") await page.setViewportSize({ width: 390, height: 664 })
      await page.goto("/?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
      const balance = Promise.withResolvers<void>()
      const reads = control.asked.getBalance ?? 0
      control.waitForBalance = balance.promise
      try {
        await panel(page).click()
        await expect.poll(() => control.asked.getBalance ?? 0).toBeGreaterThan(reads)
        await openDepositFromAccount(page)
        await depositSheet(page).getByRole("button", { name: "Back to page" }).click()
        await expect(depositSheet(page)).toHaveCount(0)
        await expect(account(page)).toBeFocused()
        const button = surface === "fixed bar" ? page.locator("#draw-bar > button") : panel(page)
        if (surface === "fixed bar")
          await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
        await expect(button).toBeVisible()
        await expect(button).toHaveText("Checking…")
        await expect(button).toBeDisabled()
        await button.evaluate((control) => {
          const root = document.documentElement
          control.addEventListener(
            "pointerdown",
            (event) => {
              root.dataset.drawAccountPointer = String(event.isTrusted)
            },
            { once: true },
          )
          control.addEventListener(
            "click",
            (event) => {
              root.dataset.drawAccountHandled = String(event.defaultPrevented)
            },
            { once: true },
          )
        })
        if (input === "pointer") {
          await button.hover()
          await page.mouse.down()
          await expect(page.locator("html")).toHaveAttribute("data-draw-account-pointer", "true")
        } else {
          await button.focus()
          await expect(button).toBeFocused()
          await page.keyboard.down("Space")
        }

        balance.resolve()
        await expect(button).toHaveText("Draw now")
        await expect(button).toBeEnabled()
        if (input === "pointer") await page.mouse.up()
        else await page.keyboard.up("Space")
        // Some browsers suppress the click entirely. A delivered click must not reach the draw.
        expect(await page.locator("html").getAttribute("data-draw-account-handled")).not.toBe(
          "false",
        )
        expect(control.quoted).toHaveLength(0)
        expect(calls.signatures).toHaveLength(0)
        expect(chain.calls.sent).toBe(0)

        if (input === "pointer") await button.click()
        else await button.press("Space")
        await expect
          .poll(() => calls.signatures, { timeout: 5_000 })
          .toEqual([{ address: alice.address }])
        await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
        expect(control.quoted).toEqual([BigInt(price)])
        expect(chain.calls.sent).toBe(0)
      } finally {
        balance.resolve()
      }
    })
  }
}

for (const [entry, dismiss] of [
  ["/market", "Close"],
  ["/market", "Escape"],
  ["/profile", "Back to page"],
  ["/profile", "Browser Back"],
] as const) {
  test(`deposit handoff from ${entry}: the open sheet keeps its recipient and focus until ${dismiss}`, async ({
    page,
  }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    const resume = await holdGacha(page)
    const sheet = depositSheet(page)
    try {
      await page.goto(entry + "?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, entry)).toHaveText(/^≈0\.\d+ SOL$/)
      await drawLink(page).click({ noWaitAfter: true })
      if (entry === "/profile") {
        await page.locator("#p-wallet").getByRole("button", { name: "Add SOL" }).click()
        await expect(sheet).toBeVisible()
      } else await openDepositFromAccount(page)
      if (entry === "/market") {
        await page.keyboard.press("Escape")
        await expect(sheet).toHaveCount(0)
        await expect(account(page)).toBeFocused()
        await openDepositFromAccount(page)
      }
      const details = sheet.getByText("Show full address", { exact: true })
      await details.press("Enter")
      await expect(sheet.getByText(alice.address, { exact: true })).toBeVisible()
      await expect(details).toBeFocused()

      resume()
      await expect(page).toHaveURL("/?lang=en")
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      await expect(sheet.locator(".deposit-chain")).toContainText("Solana Devnet", {
        timeout: 1_500,
      })
      await expect(sheet.getByText(alice.address, { exact: true })).toBeVisible()
      await expect(details).toBeFocused()
      await expect(sheet.locator(".deposit-balance b")).toHaveText("1.0000 SOL")
      await sheet.getByRole("button", { name: "Check balance" }).press("Enter")
      await expect(
        sheet.getByRole("status").filter({ hasText: "No balance increase yet" }),
      ).toBeVisible()

      if (dismiss === "Browser Back") {
        await page.goBack()
        await expect(page).toHaveURL(entry + "?lang=en")
      } else if (dismiss === "Escape") await page.keyboard.press("Escape")
      else await sheet.getByRole("button", { name: dismiss, exact: true }).press("Enter")
      await expect(sheet).toHaveCount(0)
      if (dismiss === "Browser Back") {
        const from = page.locator("#p-wallet").getByRole("button", { name: "Add SOL" })
        await expect(page.locator(":focus").and(from.or(account(page)))).toHaveCount(1)
      } else await expect(account(page)).toBeFocused()
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
    } finally {
      resume()
    }
  })
}

for (const change of ["wallet changed", "wallet still loading"] as const) {
  test(`deposit handoff: hide the old recipient when the ${change}`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    const resume = await holdGacha(page)
    const sheet = depositSheet(page)
    try {
      await page.goto("/market?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/market")).toHaveText(/^≈0\.\d+ SOL$/)
      await drawLink(page).click({ noWaitAfter: true })
      await openDepositFromAccount(page)
      await page.keyboard.press("Escape")
      await expect(sheet).toHaveCount(0)
      await expect(account(page)).toBeFocused()
      await openDepositFromAccount(page)
      await sheet.getByText("Show full address", { exact: true }).press("Enter")
      await expect(sheet.getByText(alice.address, { exact: true })).toBeVisible()
      if (change === "wallet changed") await changeWallet(page, changedWallet)
      else {
        await setLoading(page, true)
        await changeWallet(page, bob)
        await expect(page.locator("html")).toHaveAttribute("data-session", "unknown")
      }
      resume()
      await expect(page).toHaveURL("/?lang=en")
      await expect(sheet.getByText(alice.address, { exact: true })).toHaveCount(0)
      const check = sheet.getByRole("button", { name: "Check again", exact: true })
      await expect(check).toBeVisible({ timeout: 1_500 })
      if (change === "wallet still loading") {
        await check.press("Enter")
        await expect(sheet.getByText("Show full address", { exact: true })).toHaveCount(0)
        await changeWallet(page, alice)
        await setLoading(page, false)
      }
      await check.press("Enter")
      await sheet.getByText("Show full address", { exact: true }).press("Enter")
      await expect(
        sheet.getByText(change === "wallet changed" ? changedWallet.address : alice.address, {
          exact: true,
        }),
      ).toBeVisible()
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
    } finally {
      resume()
    }
  })
}

test("deposit handoff: keep the connected external wallet's guidance on arrival without a user ID", async ({
  page,
}) => {
  const { chain, control } = await serve(page, testChain({ buyer: a }))
  let signatures = 0
  control.signing = async () => {
    signatures++
    throw new Error("Unexpected signature request")
  }
  const resume = await holdGacha(page)
  const sheet = depositSheet(page)
  const guidance = sheet.getByText("The network selected in your wallet is unconfirmed.")
  try {
    await page.goto("/market?lang=en&signer=injected")
    await signIn(page).click()
    await expect(account(page)).toBeVisible()
    const sameDocument = await markDocument(page)
    await drawLink(page).click({ noWaitAfter: true })
    await openDepositFromAccount(page)
    await expect(guidance).toBeVisible()
    const back = sheet.getByRole("button", { name: "Back to page" })
    await back.focus()
    resume()
    await expect(page).toHaveURL("/?lang=en")
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    expect(await sameDocument()).toBe(true)
    await expect(guidance).toBeVisible({ timeout: 2_000 })
    await expect(back).toBeFocused()
    await expect(sheet.getByRole("button", { name: "Check balance" })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Check again" })).toHaveCount(0)
    await expect(sheet.getByText("Show full address")).toHaveCount(0)
    expect(control.quoted).toHaveLength(0)
    expect(signatures).toBe(0)
    expect(chain.calls.sent).toBe(0)
  } finally {
    resume()
  }
})

test("deposit handoff: check again for an authenticated external wallet without a user ID", async ({
  page,
}) => {
  const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
  const calls = await installSession(page, alice, null)
  const resume = await holdGacha(page)
  const sheet = depositSheet(page)
  const checkAgain = sheet.getByRole("button", { name: "Check again", exact: true })
  try {
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await drawLink(page).click({ noWaitAfter: true })
    await openDepositFromAccount(page)
    await sheet.getByText("Show full address", { exact: true }).press("Enter")
    await expect(sheet.getByText(alice.address, { exact: true })).toBeVisible()
    await changeWallet(page, null)
    await expect(signIn(page)).toBeVisible()
    await expect(sheet.getByText(alice.address, { exact: true })).toHaveCount(0)
    resume()
    await expect(page).toHaveURL("/?lang=en")
    await checkAgain.press("Enter")
    await expect(checkAgain).toBeVisible()
    await expect(sheet.getByText("Show full address")).toHaveCount(0)

    await changeWallet(page, { id: null, address: bob.address, external: true })
    await expect(account(page)).toBeVisible()
    await expect(checkAgain).toBeVisible()
    await checkAgain.press("Enter")
    await expect(
      sheet.getByText("The network selected in your wallet is unconfirmed."),
    ).toBeVisible({ timeout: 2_000 })
    await expect(sheet.getByRole("button", { name: "Check balance" })).toBeFocused()
    await expect(sheet.getByText("Show full address")).toHaveCount(0)
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
    expect(chain.calls.sent).toBe(0)
  } finally {
    resume()
  }
})

for (const direction of ["Back", "Forward"] as const) {
  test(`deposit handoff: keyboard Add SOL keeps the account menu closed after browser ${direction}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    const sheet = depositSheet(page)
    const menu = page.getByRole("menu", { name: "Account", exact: true })
    const add = menu.getByRole("menuitem", { name: "Add SOL", exact: true })
    await page.goto("/market?lang=en")
    const sameDocument = await markDocument(page)
    await expect(account(page)).toBeVisible()
    if (direction === "Forward") {
      await page.locator('#main-navigation a[data-locale-path="/profile"]').click()
      await expect(page).toHaveURL("/profile?lang=en")
      await page.goBack({ waitUntil: "commit" })
      await expect(page).toHaveURL("/market?lang=en")
    }
    // Use an unprefetched Draw URL so the Gacha request remains pending during traversal.
    const gacha = "/?lang=en&deposit-handoff=history"
    const held = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route(
      (url) =>
        url.pathname === "/" &&
        url.searchParams.get("deposit-handoff") === "history" &&
        url.searchParams.has("_rsc"),
      async (route) => {
        held.resolve()
        await release.promise
        await route.continue().catch(() => {})
      },
    )
    try {
      await drawLink(page).evaluate((link, href) => link.setAttribute("href", href), gacha)
      await drawLink(page).click({ noWaitAfter: true })
      await held.promise
      await expect(page).toHaveURL("/market?lang=en")
      await account(page).press("Enter")
      await expect(menu.getByRole("menuitem", { name: "Copy address" })).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await expect(add).toBeFocused()
      await page.keyboard.press("Space")
      await expect(sheet).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(sheet).toHaveCount(0)
      await expect(add).toBeFocused()
      await page.keyboard.press("Space")
      await expect(sheet).toBeVisible()

      if (direction === "Back") {
        release.resolve()
        await expect(page).toHaveURL(gacha)
        await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
        await expect(sheet.locator(".deposit-chain")).toContainText("Solana Devnet")
        await page.goBack({ waitUntil: "commit" })
        await expect(page).toHaveURL("/market?lang=en")
      } else {
        await page.goForward({ waitUntil: "commit" })
        await expect(page).toHaveURL("/profile?lang=en")
        await expect(page.locator("#p-wallet")).toBeVisible()
        release.resolve()
      }
      await expect(sheet).toHaveCount(0)
      await expect.soft(menu).toBeHidden({ timeout: 2_000 })
      await expect.soft(account(page)).toHaveAttribute("aria-expanded", "false", { timeout: 2_000 })
      await expect.soft(account(page)).toBeFocused({ timeout: 2_000 })
      expect(await sameDocument()).toBe(true)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
    } finally {
      release.resolve()
    }
  })
}

test("deposit handoff: the first Draw on the Market opening screen from a 404 works once", async ({
  page,
}) => {
  const { chain, control } = await serve(page, testChain({ buyer: a }), { injectSigner: false })
  const calls = await installSession(page, alice, null)
  const requestedMarket = Promise.withResolvers<void>()
  const showMarket = Promise.withResolvers<void>()
  const returnedMarket = Promise.withResolvers<number>()
  await page.route(
    (url) => url.pathname === "/market" && url.searchParams.has("_rsc"),
    async (route) => {
      const response = await route.fetch()
      requestedMarket.resolve()
      await showMarket.promise
      // A superseded navigation can abort its request before the server's response is released.
      await route.fulfill({ response }).catch(() => {})
      returnedMarket.resolve(response.status())
    },
  )
  try {
    const response = await page.goto("/no-such-page?lang=en")
    expect(response?.status()).toBe(404)
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
    await expect(account(page)).toBeVisible()
    await page.locator('#main-navigation a[data-locale-path="/market"]').click()
    const opening = page.locator('[data-route-skeleton="/market"]')
    await expect(opening).toBeVisible()
    await expect(page).toHaveURL("/no-such-page?lang=en")
    await requestedMarket.promise
    await opening.locator("a[data-free-draw]").click()
    await expect(page).toHaveURL("/?lang=en")
    await expect
      .poll(() => calls.signatures, { timeout: 5_000 })
      .toEqual([{ address: alice.address }])
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(chain.calls.sent).toBe(0)
    showMarket.resolve()
    expect(await returnedMarket.promise).toBe(200)
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    await expect(page).toHaveURL("/?lang=en")
    await expect(page.getByRole("heading", { name: "Luster Coin Pack" })).toBeVisible()
    expect(control.quoted).toEqual([BigInt(price)])
    expect(calls.signatures).toEqual([{ address: alice.address }])
    expect(chain.calls.sent).toBe(0)
  } finally {
    showMarket.resolve()
  }
})

for (const [name, selector] of [
  ["the logo", ".brand"],
  ["the Gacha menu", '#main-navigation a[data-locale-path="/"]'],
] as const)
  test(`pressing ${name} during sign-in restoration leaves Gacha ready`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    const scripts = Promise.withResolvers<void>()
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      await scripts.promise
      await route.fallback().catch(() => {})
    })
    try {
      await page.goto("/market?lang=en", { waitUntil: "commit" })
      await page.evaluate(() => sessionStorage.setItem("draw-account-delay-session", "1"))
      await drawLink(page).click({ noWaitAfter: true })
      await expect(page).toHaveURL("/?lang=en")
      const pending = () => page.evaluate((key) => sessionStorage.getItem(key), drawIntentKey)
      expect(await pending()).not.toBeNull()
      scripts.resolve()
      await expect(page.locator("html")).toHaveAttribute("data-draw-account-started", "true")
      await expect.poll(pending).toBeNull()
      await page.locator(selector).click()
      await changeWallet(page, alice)
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
      await page.waitForTimeout(500)
      await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
    } finally {
      scripts.resolve()
    }
  })

for (const [way, move] of [
  [
    "Back within the page",
    async (page: Page) => {
      await page.goBack()
      await expect(page).toHaveURL("/?lang=en")
    },
  ],
  [
    "a menu press that is taken back",
    async (page: Page) => {
      await page.locator('#main-navigation a[data-locale-path="/market"]').click()
      await page.locator('#main-navigation a[data-locale-path="/"]').click()
    },
  ],
] as const)
  test(`${way} during the preparation keeps the purchase`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const show = await holdPayload(page, "/market")
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
    await page.locator(".skip").press("Enter")
    await expect(page).toHaveURL("/?lang=en#content")
    const balance = Promise.withResolvers<void>()
    control.waitForBalance = balance.promise
    try {
      await panel(page).click()
      await expect(action(page)).toHaveAttribute("data-purchase-step", "preparing")
      await move(page)
      balance.resolve()
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      expect(control.quoted).toEqual([BigInt(price)])
    } finally {
      balance.resolve()
      show()
    }
  })

for (const first of ["timer", "session"] as const) {
  test(`an expired guest press tells the buyer once when the ${first} updates first`, async ({
    page,
  }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, null, alice)
    await page.clock.install()
    await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-login", "1"))
    await page.goto("/?lang=en")
    await expect(signIn(page)).toBeVisible()
    await panel(page).click()
    await expect.poll(() => calls.logins).toBe(1)
    const duration = 5 * 60_000 + 1
    if (first === "timer") await page.clock.fastForward(duration)
    else await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + duration)
    await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-finish-login")))
    await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(1)
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
    await panel(page).click()
    await expect.poll(() => calls.signatures).toHaveLength(1)
  })
}

test("cancelling after the guest login deadline tells the buyer once", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, null, alice)
  await page.clock.install()
  await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-login", "1"))
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect.poll(() => calls.logins).toBe(1)
  await page.clock.fastForward(5 * 60_000 + 1)
  const notice = page.getByRole("alert").filter({ hasText: "Can’t check now" })
  await expect(notice).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-cancel-login")))
  await expect(notice).toHaveCount(1)
  await expect(signIn(page)).toBeVisible()
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
})

test("an expired guest press tells the buyer after the first wallet is ready", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, null, { id: alice.id, address: null })
  await page.clock.install()
  await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-login", "1"))
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect.poll(() => calls.logins).toBe(1)
  await page.clock.fastForward(5 * 60_000 + 1)
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-finish-login")))
  await expect(account(page)).toBeVisible()
  const notice = page.getByRole("alert").filter({ hasText: "Can’t check now" })
  await expect(notice).toHaveCount(0)
  await changeWallet(page, alice)
  await expect(notice).toHaveCount(1)
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
  await panel(page).click()
  await expect.poll(() => calls.signatures).toHaveLength(1)
})

test("retrying a failed sign-in continues the original draw once", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, null, alice)
  await page.addInitScript(() => sessionStorage.setItem("draw-account-delay-login", "1"))
  await page.goto("/?lang=en")
  await expect(signIn(page)).toBeVisible()
  await panel(page).click()
  await expect.poll(() => calls.logins).toBe(1)
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-fail-login")))
  const notice = page.locator(".operation-toast").filter({ hasText: "Couldn’t sign in." })
  await notice.getByRole("button", { name: "Retry" }).click()
  await expect.poll(() => calls.logins).toBe(2)
  await page.evaluate(() => window.dispatchEvent(new Event("draw-account-test-finish-login")))
  await expect.poll(() => calls.signatures).toHaveLength(1)
  expect(control.quoted).toEqual([BigInt(price)])
})

test("a page left while its quote is coming back asks for no signature", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    "**/api/gacha/quote",
    async (route) => {
      entered.resolve()
      await release.promise
      await route.fallback()
    },
    { times: 1 },
  )
  try {
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await panel(page).click()
    await entered.promise
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }))
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
    })
    release.resolve()
    await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
    expect(control.quoted).toHaveLength(1)
    expect(calls.signatures).toHaveLength(0)
    await panel(page).click()
    await expect.poll(() => calls.signatures).toHaveLength(1)
  } finally {
    release.resolve()
  }
})

const fee = (page: Page, from: string) =>
  from === "/" ? page.locator("#m-action .network-cost dd") : page.locator(".draw-cost-fee").first()
const press = (page: Page, from: string) => (from === "/" ? panel(page) : drawLink(page))

async function waitForDraw(button: Locator, amount: Locator) {
  await expect(button).toBeEnabled()
  await expect(amount.locator(".sk")).toHaveCount(0)
  await expect(amount).toHaveText(/^≈0\.\d+ SOL$/)
}

for (const [index, { from, external, initial, next, confirmation, shift, clickOnly }] of [
  { from: "/profile", initial: alice, next: bob },
  { from: "/profile", initial: alice, next: changedWallet, external: true },
  { from: "/market", initial: alice, next: bob, external: true },
  { from: "/market", initial: alice, next: changedWallet, clickOnly: true },
  { from: "/", initial: alice, next: bob },
  { from: "/", initial: alice, next: changedWallet, external: true },
  { from: "/profile", next: alice, confirmation: "shown" },
  { from: "/profile", initial: alice, next: alice, confirmation: "hidden" },
  { from: "/market", initial: { ...alice, address: null }, next: alice, confirmation: "shown" },
  { from: "/", initial: alice, next: bob, shift: true },
].entries())
  test(`handles sign-in updates (${shift ? 19 : index + 1})`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: next === alice ? a : b }))
    const calls = await installSession(page, { ...(initial ?? next), external }, null)
    const html = page.locator("html")
    if (from !== "/") {
      await page.goto("/?lang=en")
      await expect(account(page)).toBeVisible()
      if (!initial)
        await page.evaluate(() => {
          sessionStorage.removeItem("luster-tab-account")
          localStorage.removeItem("luster-draw-account")
        })
    }
    if (from !== "/")
      await page.evaluate(() => sessionStorage.setItem("draw-account-delay-session", "1"))
    await page.goto(from + "?lang=en")
    await expect(html).toHaveAttribute("data-draw-account-started", "true")
    const button = press(page, from)
    if (from === "/") await waitForDraw(button, fee(page, from))
    await button.scrollIntoViewIfNeeded()
    const box = (await button.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    if (shift) await page.keyboard.press("Shift")
    await changeWallet(page, { ...next, external })
    await expect(html).toHaveAttribute("data-session", "in")
    await expect(fee(page, from)).toHaveText(/^≈0\.\d+ SOL$/)
    if (confirmation === "hidden") await expect(fee(page, from).locator(".sk")).toHaveCount(0)
    if (!confirmation) {
      await button.evaluate((control) => {
        control.addEventListener(
          "click",
          (event) => {
            document.documentElement.dataset.drawAccountHandled = String(event.defaultPrevented)
          },
          { once: true },
        )
      })
    }
    await page.mouse.up()
    if (!confirmation) {
      await expect(html).toHaveAttribute("data-draw-account-handled", "true", { timeout: 3_000 })
      await expect(page).toHaveURL(from + "?lang=en")
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
      if (from === "/" && !external) {
        await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
        await expect(fee(page, from).locator(".sk")).toHaveCount(0)
      }
      if (clickOnly) await button.evaluate((control) => (control as HTMLElement).click())
      else await button.press("Enter")
    }
    await expect.poll(() => calls.signatures).toEqual([{ address: next.address }])
    await expect(html).toHaveAttribute(
      "data-draw-confirmation",
      confirmation ?? (external || clickOnly ? "shown" : "hidden"),
    )
    expect(calls.logins).toBe(0)
    expect(control.quoted).toEqual([BigInt(price)])
    expect(chain.calls.sent).toBe(0)
  })

for (const [index, { bar, next, shift }] of [
  { bar: false, next: bob },
  { bar: false, next: alice },
  { bar: true, next: bob },
  { bar: true, next: alice },
  { bar: false, next: bob, shift: true },
  { bar: true, next: bob, shift: true },
].entries())
  test(`handles sign-in updates (${index + (shift ? 13 : 10)})`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: next === alice ? a : b }))
    const calls = await installSession(page, alice, null)
    if (bar) await page.setViewportSize({ width: 390, height: 664 })
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    if (bar) await page.evaluate(() => scrollTo(0, document.body.scrollHeight))
    const button = bar ? page.locator("#draw-bar > button") : panel(page)
    const amounts = bar ? page.locator("#draw-bar .draw-cost-fee") : fee(page, "/")
    await expect(button).toBeVisible()
    await waitForDraw(button, amounts)
    await button.evaluate((control) => {
      control.addEventListener(
        "click",
        (event) => {
          document.documentElement.dataset.drawAccountHandled = String(event.defaultPrevented)
        },
        { once: true },
      )
    })
    await button.focus()
    await page.keyboard.down("Space")
    if (shift) await page.keyboard.press("Shift")
    await changeWallet(page, next)
    await expect(page.locator("html")).toHaveAttribute("data-session", "in")
    await expect(amounts).toHaveText(/^≈0\.\d+ SOL$/)
    await page.keyboard.down("Space")
    await page.keyboard.up("Space")
    const html = page.locator("html")
    if (next === bob) {
      await expect(html).toHaveAttribute("data-draw-account-handled", "true", { timeout: 3_000 })
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
    } else {
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      await expect(html).toHaveAttribute("data-draw-confirmation", "hidden")
      expect(control.quoted).toEqual([BigInt(price)])
    }
    expect(chain.calls.sent).toBe(0)
  })

for (const [index, enter] of [true, false].entries())
  test(`handles sign-in updates (${index + 14})`, async ({ page }) => {
    const { chain, control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const html = page.locator("html")
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await page.evaluate((key) => {
      sessionStorage.removeItem(key)
      sessionStorage.setItem("draw-account-delay-session", "1")
    }, tabAccountKey)
    await page.goto("/market?lang=en")
    await expect(html).toHaveAttribute("data-draw-account-started", "true")
    await expect(html).toHaveAttribute("data-session", "unknown")
    expect(await page.evaluate((key) => localStorage.getItem(key), drawAccountKey)).not.toBeNull()
    await expect(fee(page, "/market")).toHaveText(/^≈0\.\d+ SOL$/)
    const sameDocument = await markDocument(page)
    const button = drawLink(page)
    if (enter) await button.press("Enter")
    else await button.evaluate((control) => (control as HTMLElement).click())
    await expect(page).toHaveURL("/?lang=en")
    expect(await sameDocument()).toBe(true)
    await changeWallet(page, alice)
    await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
    await expect(html).toHaveAttribute("data-draw-confirmation", "shown", { timeout: 3_000 })
    expect(control.quoted).toEqual([BigInt(price)])
    expect(chain.calls.sent).toBe(0)
  })

test.describe(() => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 664 } })

  test("handles sign-in updates (16)", async ({ browserName, page }) => {
    test.skip(browserName !== "chromium")
    const { chain, control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await waitForDraw(drawLink(page), fee(page, "/market"))
    await drawLink(page).tap()
    await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
    await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "hidden")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(chain.calls.sent).toBe(0)
  })
})

for (const [index, input] of ["Enter with Space", "Space", "Enter"].entries())
  test(`handles sign-in updates (${20 + index})`, async ({ page, browserName }) => {
    test.skip(input === "Space" && browserName !== "webkit")
    const { chain, control } = await serve(page, testChain({ buyer: b }), { injectSigner: false })
    const calls = await installSession(page, alice, null)
    const button = panel(page)
    const ready = async () => {
      await expect(button).toHaveAttribute("data-look", "draw")
      await waitForDraw(button, fee(page, "/"))
    }
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()
    await ready()
    await button.evaluate((control) => {
      control.addEventListener("keydown", (event) => {
        const key = event as KeyboardEvent
        if (key.key === "Enter" && key.repeat)
          document.documentElement.dataset.drawAccountHandled = String(key.defaultPrevented)
      })
    })
    await button.focus()
    if (input !== "Enter") await page.keyboard.down("Space")
    if (input !== "Space") await page.keyboard.down("Enter")
    await changeWallet(page, bob)
    await ready()
    const quotes = control.quoted.length
    if (input === "Space") {
      await page.keyboard.press("Tab")
      await page.keyboard.press("Shift+Tab")
      await expect(button).toBeFocused()
    } else {
      await page.keyboard.down("Enter")
      await page.keyboard.up("Enter")
    }
    if (input !== "Enter") await page.keyboard.up("Space")

    if (input === "Space") {
      await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
      await expect.poll(() => calls.signatures).toEqual([{ address: bob.address }])
      expect(control.quoted).toHaveLength(quotes + 1)
    } else {
      await expect(page.locator("html")).toHaveAttribute("data-draw-account-handled", "true")
      expect(control.quoted).toHaveLength(quotes)
      expect(calls.signatures.filter((call) => call.address === bob.address)).toEqual([])
    }
    expect(chain.calls.sent).toBe(0)
  })

test("handles sign-in updates (23)", async ({ page }) => {
  const { chain, control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  await page.goto("/?lang=en")
  await expect(account(page)).toBeVisible()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
  await expect(fee(page, "/").locator(".sk")).toHaveCount(0)
  await panel(page).press("Enter")
  await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
  await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "hidden")
  expect(control.quoted).toEqual([BigInt(price)])
  expect(chain.calls.sent).toBe(0)
})

const newTabs = ["/market", "/profile"].flatMap((path) =>
  [false, true].flatMap((early) => [false, true].map((change) => ({ path, early, change }))),
)

for (const [index, { path, early, change }] of newTabs.entries())
  test(`handles sign-in updates (${38 + index})`, async ({ page, context }) => {
    const next = change ? bob : alice
    const chain = testChain({ buyer: change ? b : a })
    await serve(page, chain)
    await installSession(page, alice, null)
    await page.goto("/?lang=en")
    await expect(account(page)).toBeVisible()

    const tab = await context.newPage()
    const { control } = await serve(tab, chain)
    const calls = await installSession(tab, alice, null)
    await tab.addInitScript(() => sessionStorage.setItem("draw-account-delay-session", "1"))
    const scripts = Promise.withResolvers<void>()
    if (early)
      await tab.route("**/_next/static/chunks/*.js", async (route) => {
        await scripts.promise
        await route.fallback().catch(() => {})
      })
    const html = tab.locator("html")
    const source = path + "?lang=en"
    const shared = () =>
      tab.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), drawAccountKey)
    try {
      await tab.goto(source, { waitUntil: "commit" })
      const button = drawLink(tab)
      await expect(button).toBeVisible()
      if (early) {
        await expect(fee(tab, path).locator(".sk")).toHaveCount(1)
        await expect(html).not.toHaveAttribute("data-draw-account-started", "true")
      } else {
        await expect(html).toHaveAttribute("data-draw-account-started", "true")
        await expect(html).toHaveAttribute("data-session", "unknown")
      }
      expect(await tab.evaluate((key) => sessionStorage.getItem(key), tabAccountKey)).toBeNull()
      await expect.poll(shared).toEqual({ user: alice.id, address: alice.address })
      await button.scrollIntoViewIfNeeded()
      const box = (await button.boundingBox())!
      await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await tab.mouse.down()
      if (change) {
        await changeWallet(page, next)
        await expect.poll(shared).toEqual({ user: next.id, address: next.address })
      }
      await tab.mouse.up()
      await expect(tab).toHaveURL(change ? source : "/?lang=en")
      scripts.resolve()
      await expect(html).toHaveAttribute("data-draw-account-started", "true")
      await changeWallet(tab, next)
      if (change) {
        await expect(html).toHaveAttribute("data-session", "in")
        await expect(tab).toHaveURL(source)
        expect(control.quoted).toHaveLength(0)
        expect(calls.signatures).toHaveLength(0)
        await button.click()
        await expect(tab).toHaveURL("/?lang=en")
      }
      await expect.poll(() => calls.signatures).toEqual([{ address: next.address }])
      if (!change) await expect(html).toHaveAttribute("data-draw-confirmation", "shown")
      expect(control.quoted).toEqual([BigInt(price)])
      expect(chain.calls.sent).toBe(0)
    } finally {
      scripts.resolve()
    }
  })

for (const [index, { saved, change }] of [
  { saved: true, change: false },
  { saved: true, change: true },
  { saved: false, change: false },
  { saved: false, change: true },
].entries())
  test(`handles sign-in updates (${50 + index})`, async ({ page, context }) => {
    const next = change ? changedWallet : alice
    const chain = testChain({ buyer: change ? b : a })
    const { control } = await serve(page, chain)
    const calls = await installSession(page, saved ? { ...alice, address: null } : alice, null)
    const source = "/market?lang=en"
    const html = page.locator("html")
    const tabAccount = () =>
      page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "null"), tabAccountKey)
    const sharedAccount = () =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), drawAccountKey)
    const delaySession = () => sessionStorage.setItem("draw-account-delay-session", "1")
    let other: Page | undefined
    if (saved) {
      await page.goto(source)
      await expect.poll(tabAccount).toEqual({ user: alice.id, address: null })
      await page.evaluate(delaySession)
      other = await context.newPage()
      await serve(other, chain)
      await installSession(other, alice, null)
      await other.goto("/?lang=en")
      await expect.poll(sharedAccount).toEqual({ user: alice.id, address: alice.address })
      await page.reload()
    } else {
      await page.addInitScript(delaySession)
      await page.goto(source)
    }
    await expect(html).toHaveAttribute("data-draw-account-started", "true")
    await expect(html).toHaveAttribute("data-session", "unknown")
    expect(await tabAccount()).toEqual(saved ? { user: alice.id, address: null } : null)
    const button = drawLink(page)
    await button.scrollIntoViewIfNeeded()
    const box = (await button.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    if (other) {
      if (change) await changeWallet(other, next)
      await expect.poll(sharedAccount).toEqual({ user: next.id, address: next.address })
    } else {
      await changeWallet(page, alice)
      await expect.poll(tabAccount).toEqual({ user: alice.id, address: alice.address })
      if (change) await changeWallet(page, next)
      await expect.poll(tabAccount).toEqual({ user: next.id, address: next.address })
    }
    await page.mouse.up()
    if (change) {
      await expect(page).toHaveURL(source)
      if (other) await changeWallet(page, next)
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      await button.click()
    }
    await expect(page).toHaveURL("/?lang=en")
    if (other) await changeWallet(page, next)
    await expect.poll(() => calls.signatures).toEqual([{ address: next.address }])
    if (!change) await expect(html).toHaveAttribute("data-draw-confirmation", "shown")
    expect(control.quoted).toEqual([BigInt(price)])
    expect(chain.calls.sent).toBe(0)
  })

test.describe(() => {
  test.use({ hasTouch: true })
  test.skip(({ browserName }) => browserName !== "webkit")

  for (const [index, { path, tap }] of [
    { path: "/", tap: false },
    { path: "/", tap: true },
    { path: "/market", tap: false },
    { path: "/market", tap: true },
  ].entries())
    test(`handles sign-in updates (${30 + index})`, async ({ page }) => {
      const { chain, control } = await serve(page, testChain({ buyer: b }), { injectSigner: false })
      const calls = await installSession(page, alice, null)
      await page.goto(path + "?lang=en")
      await expect(account(page)).toBeVisible()
      const button = press(page, path)
      await waitForDraw(button, fee(page, path))
      await button.focus()
      const modifier = path === "/" ? "" : "Alt+"
      await page.keyboard.press(modifier + "Shift+Tab")
      await page.keyboard.press(modifier + "Tab")
      await expect(button).toBeFocused()
      await button.evaluate((element, next) => {
        element.addEventListener(
          "pointerup",
          () => {
            localStorage.setItem("privy:draw-account-fixture", JSON.stringify(next))
            window.dispatchEvent(new Event("draw-account-test-changed"))
          },
          { once: true },
        )
        element.addEventListener(
          "click",
          (event) => {
            setTimeout(() => {
              document.documentElement.dataset.drawAccountHandled = String(event.defaultPrevented)
            })
          },
          { once: true },
        )
      }, bob)
      if (tap) await button.tap()
      else await button.click()
      await expect(page.locator("html")).toHaveAttribute("data-draw-account-handled", "true", {
        timeout: 3_000,
      })
      await expect(page).toHaveURL(path + "?lang=en")
      expect(control.quoted).toHaveLength(0)
      expect(calls.signatures).toHaveLength(0)
      expect(chain.calls.sent).toBe(0)
    })
})

/** Answers the rent read, which the fee is made of, only as the test says. */
async function holdFee(page: Page) {
  const release = Promise.withResolvers<void>()
  const rent = { unreadable: false, release: release.resolve }
  await page.route(clusters.devnet.rpc + "**", async (route) => {
    if (route.request().postDataJSON().method !== "getMinimumBalanceForRentExemption")
      return route.fallback()
    if (rent.unreadable) return route.fulfill({ status: 503 })
    await release.promise
    await route.fallback()
  })
  return rent
}

// At 320px a pack card shows its cost in two lines.
for (const [from, width] of [["/"], ["/market"], ["/profile"], ["/market", 320]] as const)
  for (const seen of [true, false])
    test(`a press from ${from}${width ? ` at ${width}px` : ""} ${seen ? "beside its fee skips" : "before its fee keeps"} the confirmation`, async ({
      page,
    }) => {
      const { control } = await serve(page, testChain({ buyer: a }))
      const calls = await installSession(page, alice, null)
      const rent = await holdFee(page)
      if (seen) rent.release()
      if (width) await page.setViewportSize({ width, height: 664 })
      try {
        await page.goto(from + "?lang=en")
        await expect(account(page)).toBeVisible()
        if (width) await expect(page.locator(".pack-link .draw-cost")).toHaveCSS("height", "36px")
        if (seen) await waitForDraw(press(page, from), fee(page, from))
        else await expect(fee(page, from).locator(".sk")).toHaveCount(1)
        await press(page, from).click()
        rent.release()
        await expect.poll(() => calls.signatures).toHaveLength(1)
        await expect(page.locator("html")).toHaveAttribute(
          "data-draw-confirmation",
          seen ? "hidden" : "shown",
        )
        expect(control.quoted).toEqual([BigInt(price)])
      } finally {
        rent.release()
      }
    })

for (const [lastPress, label] of [
  ["draw", "a draw on the Market opening screen keeps the confirmation"],
  ["menu", "returning to Gacha keeps the same purchase"],
  ["market", "a slow quote lets the buyer draw again"],
] as const)
  test(label, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const menu = (path: string) => page.locator(`#main-navigation a[data-locale-path="${path}"]`)
    const releaseMenu = await holdPayload(page, "/market")
    const request = Promise.withResolvers<void>()
    const response = Promise.withResolvers<void>()
    await page.route(
      "**/api/gacha/quote",
      async (route) => {
        request.resolve()
        await response.promise
        await route.fallback()
      },
      { times: 1 },
    )
    await page.clock.install()
    try {
      await page.goto("/?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
      if (lastPress === "market") {
        const releaseGacha = await holdPayload(page, "/")
        try {
          await page.goto("/market?lang=en")
          await expect(fee(page, "/market")).toHaveText(/^≈0\.\d+ SOL$/)
          await drawLink(page).click()
          await page.clock.fastForward(26_500)
        } finally {
          releaseGacha()
        }
        await request.promise
        await page.clock.fastForward(4_500)
        response.resolve()
        await expect(page.getByText("Can’t check now", { exact: true })).toBeVisible()
        expect(calls.signatures).toHaveLength(0)
      } else {
        await panel(page).click()
        await request.promise
        await menu("/market").click()
        response.resolve()
        await expect.poll(() => control.quoted.length).toBe(1)
        await page.clock.runFor(500)
        await page.clock.fastForward(41_000)
        if (lastPress === "draw") {
          const opening = page.locator('[data-route-skeleton="/market"]')
          await expect(opening.locator(".draw-cost-fee .sk")).toHaveCount(1)
          await opening.locator("a[data-free-draw]").click()
        } else await menu("/").click()
        await expect.poll(() => calls.signatures.length).toBe(1)
        await expect(page.locator("html")).toHaveAttribute(
          "data-draw-confirmation",
          lastPress === "draw" ? "shown" : "hidden",
        )
      }
      expect(control.quoted).toEqual([BigInt(price)])
    } finally {
      response.resolve()
      releaseMenu()
    }
  })

for (const { from, path, early, pack } of [
  { from: "Profile before its scripts", path: "/profile", early: true, pack: "#p-wallet" },
  { from: "the opening screen over Gacha", path: "/profile", early: false, pack: "#p-wallet" },
  { from: "Market before its scripts", path: "/market", early: true, pack: ".pack-link" },
  {
    from: "the Market opening screen over Gacha",
    path: "/market",
    early: false,
    pack: ".pack-link",
  },
] as const)
  test(`a press on ${from} draws once and keeps the confirmation`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const scripts = Promise.withResolvers<void>()
    // The menu page stays on its way, also when Gacha asks for it ahead of the press.
    if (!early)
      await page.route(
        (url) => url.searchParams.has("_rsc"),
        () => {},
      )
    try {
      // This visit leaves the hint and the account that a press before the shell needs.
      await page.goto("/?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
      if (early) {
        await page.route("**/_next/static/chunks/*.js", async (route) => {
          await scripts.promise
          await route.fallback().catch(() => {})
        })
        await page.goto(path + "?lang=en", { waitUntil: "commit" })
      } else await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
      const scene = page.locator(`${early ? "" : `[data-route-skeleton="${path}"] `}${pack}`)
      await expect(scene.locator(".draw-cost-fee .sk")).toHaveCount(1)
      await scene.locator("a[data-free-draw]").click({ noWaitAfter: true })
      await expect(page).toHaveURL("/?lang=en")
      scripts.resolve()
      await expect
        .poll(() => calls.signatures, { timeout: 4_000 })
        .toEqual([{ address: alice.address }])
      await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
      expect(control.quoted).toEqual([BigInt(price)])
    } finally {
      scripts.resolve()
    }
  })

/** Opens Profile over Gacha and presses its Draw now without letting go. Profile itself arrives with `arrive`. */
async function holdOverGacha(page: Page) {
  const arrival = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === "/profile" && url.searchParams.has("_rsc"),
    async (route) => {
      await arrival.promise
      await route.fallback().catch(() => {})
    },
  )
  await page.goto("/?lang=en")
  await expect(account(page)).toBeVisible()
  await expect(fee(page, "/")).toHaveText(/^≈0\.\d+ SOL$/)
  await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
  await page.locator("[data-route-skeleton] a[data-free-draw]").hover()
  await page.mouse.down()
  return async () => {
    arrival.resolve()
    await expect(page).toHaveURL("/profile?lang=en")
    await expect(page.locator("#content > .profile")).toBeAttached()
  }
}

for (const [name, next] of [
  ["sign-in switch", bob],
  ["sign-out", null],
] as const)
  test(`Profile handles ${name}`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: b }))
    const calls = await installSession(page, alice, null)
    const arrive = await holdOverGacha(page)
    if (!next) await arrive()
    await changeWallet(page, next)
    await expect(page.locator("html")).toHaveAttribute("data-session", next ? "in" : "out")
    if (next) await arrive()
    await page.mouse.up()
    await expect(page.locator("[data-route-skeleton]")).toHaveCount(0)
    await expect(page).toHaveURL("/profile?lang=en")
    expect(await page.evaluate((key) => sessionStorage.getItem(key), drawIntentKey)).toBeNull()
    expect(control.quoted).toHaveLength(0)
    expect(calls.signatures).toHaveLength(0)
    expect(calls.logins).toBe(0)
  })

test("Profile handles a sign-in update", async ({ page }) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const arrive = await holdOverGacha(page)
  await arrive()
  const opening = page.locator("[data-route-skeleton]")
  await expect(opening).toBeVisible()

  const tabAccount = () =>
    page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "null"), tabAccountKey)
  await changeWallet(page, { ...alice, address: null })
  await expect.poll(tabAccount).toEqual({ user: alice.id, address: null })
  await expect(opening).toHaveCount(0)
  await page.mouse.up()
  await changeWallet(page, alice)
  await expect.poll(tabAccount).toEqual({ user: alice.id, address: alice.address })

  await expect(page).toHaveURL("/profile?lang=en")
  expect(await page.evaluate((key) => sessionStorage.getItem(key), drawIntentKey)).toBeNull()
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
})

test("a press held over Gacha while Profile arrives draws once with the buyer who pressed", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const arrive = await holdOverGacha(page)
  await arrive()
  await page.mouse.up()
  await expect(page).toHaveURL("/?lang=en")
  await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
  await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
  expect(control.quoted).toEqual([BigInt(price)])
})

/** How far the fee's text lies over the end of its own name, and the amounts past either end of their row, in CSS pixels. */
const crowding = (page: Page) =>
  page.locator(".pack-link .draw-cost").evaluate((row) => {
    const box = (selector: string) => {
      const range = document.createRange()
      range.selectNodeContents(row.querySelector(selector)!)
      return range.getBoundingClientRect()
    }
    const [price, fee] = [box(".draw-cost-price"), box(".draw-cost-fee")]
    const { left, right } = row.getBoundingClientRect()
    return {
      overName: box(".draw-cost-label:not(.sr-only)").right - fee.left,
      pastLeft: left - Math.min(price.left, fee.left),
      pastRight: Math.max(price.right, fee.right) - right,
    }
  })

/** Larger text in boxes of the same width, as Firefox's "Zoom Text Only" and some phones' text size do. */
const enlargeText = (page: Page, scale: number) =>
  page.locator(".pack-link").evaluate((card, scale) => {
    const enlarge = (nodes: Iterable<HTMLElement>) => {
      const sizes = [...nodes].map(
        (node) => [node, parseFloat(getComputedStyle(node).fontSize)] as const,
      )
      for (const [node, size] of sizes) node.style.fontSize = `${size * scale}px`
    }
    enlarge(card.querySelectorAll(":not(.draw-cost-price > span)"))
    // The price first shrinks to the column that the larger name leaves.
    enlarge(card.querySelectorAll(".draw-cost-price > span"))
  }, scale)

// At 320px, text a little larger pushes the price out of its row, and text larger still also moves the fee.
for (const [amount, crowded, width, scale] of [
  ["fee", "overName", 223, 1],
  ["price", "pastRight", 320, 1.35],
  ["fee", "overName", 320, 1.5],
] as const)
  test(`a Market press beside a ${amount} without room keeps the confirmation (${width}px, text ${Math.round(scale * 100)}%)`, async ({
    page,
  }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    await page.setViewportSize({ width, height: 664 })
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await waitForDraw(drawLink(page), fee(page, "/market"))
    await page.evaluate(() => document.fonts.ready)
    if (scale !== 1) await enlargeText(page, scale)
    expect((await crowding(page))[crowded]).toBeGreaterThan(1)
    await drawLink(page).click()
    await expect.poll(() => calls.signatures).toHaveLength(1)
    await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
    expect(control.quoted).toEqual([BigInt(price)])
  })

// Each of these leaves the check one single reason, in a row that otherwise skips the confirmation.
for (const [name, selector, shift, only] of [
  ["a fee over its name", ".draw-cost-fee", -24, "overName"],
  ["a fee past the right end of its row", ".draw-cost-fee", 8, "pastRight"],
  ["a price past the left end of its row", ".draw-cost-price", -8, "pastLeft"],
  ["a fee with its lower part covered", ".draw-cost-fee", 0, null],
] as const)
  test(`a Market press beside ${name} keeps the confirmation`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    await page.setViewportSize({ width: 390, height: 664 })
    await page.goto("/market?lang=en")
    await expect(account(page)).toBeVisible()
    await waitForDraw(drawLink(page), fee(page, "/market"))
    await page.evaluate(() => document.fonts.ready)
    await drawLink(page).scrollIntoViewIfNeeded()
    await page.locator(`.pack-link ${selector}`).evaluate((amount, shift) => {
      if (shift) {
        ;(amount as HTMLElement).style.transform = `translateX(${shift}px)`
        return
      }
      const range = document.createRange()
      range.selectNodeContents(amount)
      const { left, top, width, height } = range.getBoundingClientRect()
      const cover = document.createElement("div")
      cover.style.cssText = `position:fixed;z-index:1;background:#fff;left:${left}px;top:${top + height * 0.7}px;width:${width}px;height:${height * 0.3}px`
      document.body.append(cover)
    }, shift)
    for (const [reason, by] of Object.entries(await crowding(page)))
      if (reason === only) expect(by, reason).toBeGreaterThan(2)
      else expect(by, reason).toBeLessThan(1)
    await drawLink(page).click()
    await expect.poll(() => calls.signatures).toHaveLength(1)
    await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
    expect(control.quoted).toEqual([BigInt(price)])
  })

test("a Market press beside a fee half under the header keeps the confirmation", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  await page.goto("/market?lang=en")
  await expect(account(page)).toBeVisible()
  const amount = fee(page, "/market")
  await waitForDraw(drawLink(page), amount)
  // The upper part of the digits goes under the header, and their middle stays in view.
  const covered = await amount.evaluate((node) => {
    const header = document.querySelector(".bar")!
    const { top, height } = node.getBoundingClientRect()
    scrollBy(0, top + height * 0.4 - header.getBoundingClientRect().bottom)
    const now = node.getBoundingClientRect()
    return (header.getBoundingClientRect().bottom - now.top) / now.height
  })
  expect(covered).toBeGreaterThan(0.3)
  expect(covered).toBeLessThan(0.5)
  await drawLink(page).click()
  await expect.poll(() => calls.signatures).toHaveLength(1)
  await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
  expect(control.quoted).toEqual([BigInt(price)])
})

for (const from of ["/market", "/profile"])
  test(`a press from ${from} beside a dash for its fee goes to Gacha and asks to confirm once`, async ({
    page,
  }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const rent = await holdFee(page)
    rent.unreadable = true
    try {
      await page.goto(from + "?lang=en")
      await expect(account(page)).toBeVisible()
      await expect(fee(page, from)).toHaveText("—")
      await expect(drawLink(page)).not.toHaveAttribute("aria-disabled")
      // Reads from here on wait, so the dash is what the buyer sees at the press.
      rent.unreadable = false
      await drawLink(page).click()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      expect(calls.signatures).toHaveLength(0)
      rent.release()
      await expect.poll(() => calls.signatures).toHaveLength(1)
      await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
      expect(control.quoted).toEqual([BigInt(price)])
    } finally {
      rent.release()
    }
  })

test("a Market press whose fee stays unreadable starts nothing and says so at Gacha", async ({
  page,
}) => {
  const { control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const rent = await holdFee(page)
  rent.release()
  rent.unreadable = true
  await page.goto("/market?lang=en")
  await expect(account(page)).toBeVisible()
  await expect(fee(page, "/market")).toHaveText("—")
  await drawLink(page).click()
  await expect(page).toHaveURL((url) => url.pathname === "/")
  await expect(page.getByRole("alert").filter({ hasText: "Can’t check now" })).toHaveCount(1)
  expect(control.quoted).toHaveLength(0)
  expect(calls.signatures).toHaveLength(0)
  rent.unreadable = false
  await panel(page).click()
  await expect.poll(() => calls.signatures).toHaveLength(1)
})

for (const from of ["/market", "/profile"]) {
  for (const navigation of ["router", "document"] as const)
    test(`a press from ${from} survives a state-only replacement (${navigation})`, async ({
      page,
    }) => {
      const { control } = await serve(page, testChain({ buyer: a }))
      const calls = await installSession(page, alice, null)
      await page.goto(from + "?lang=en")
      await expect(account(page)).toBeVisible()
      const sameDocument = await markDocument(page)
      const link = drawLink(page)
      await link.evaluate((element, navigation) => {
        if (navigation === "document") element.setAttribute("rel", "external")
        document.addEventListener(
          "luster-draw-intent",
          () => {
            history.replaceState({ ...history.state, pressScroll: scrollY }, "")
          },
          { once: true },
        )
      }, navigation)
      await link.click()
      await expect(page).toHaveURL((url) => url.pathname === "/")
      expect(await sameDocument()).toBe(navigation === "router")
      await expect.poll(() => calls.signatures).toHaveLength(1)
      expect(control.quoted).toEqual([BigInt(price)])
    })
}

/** Signs Alice in to Profile with a paid pack this browser has not opened. Its coin has already arrived. */
async function unopenedPack(page: Page, { coins = 0, history = false } = {}) {
  const { chain, control } = await serve(page, testChain({ buyer: a }))
  const calls = await installSession(page, alice, null)
  const result = savedPurchase(alice.address)
  const { ticket, signature } = result
  await savePurchases(
    page,
    alice.address,
    history
      ? [result, savedPurchase(alice.address, { ticket: "7".repeat(44), serial: 62 })]
      : [result],
    [],
    { requestId: "0".repeat(32), ticket, signature, lastValidBlockHeight: 300, paid: price },
  )
  const inventory = {
    unavailable: false,
    waiting: undefined as Promise<void> | undefined,
  }
  await page.route("**/api/v3/inventory?*owner=*", async (route) => {
    await inventory.waiting
    if (inventory.unavailable) return route.fulfill({ status: 503, json: {} })
    if (coins) return route.fallback()
    await route.fulfill({
      json: { index: {}, items: [], total: 0, pages: 1 },
    })
  })
  const nothingPaid = () => {
    expect(control.asked.quote ?? 0).toBe(0)
    expect(calls.signatures).toHaveLength(0)
    expect(chain.calls.sent).toBe(0)
  }
  return { ticket, inventory, nothingPaid }
}
const packLinks = (page: Page) =>
  page.locator('#p-coins .prize-pack, #p-pulls a[aria-label="Open the pack"]')
const packCard = (page: Page) =>
  page.locator("#p-coins").getByRole("link", { name: "Unopened Luster Coin Pack Open" })
const packRow = (page: Page) =>
  page.locator("#p-pulls").getByRole("link", { name: "Open the pack", exact: true })
const show = (page: Page, tab: "Coins" | "Pulls") =>
  page.locator(".tabs").getByText(tab, { exact: true }).click()

for (const [from, coins] of [
  ["Coins", 0],
  ["Pulls", 1],
] as const)
  test(`one press in ${from} opens the pack a buyer of ${coins} coins left, and pays nothing`, async ({
    page,
  }) => {
    const { ticket, nothingPaid } = await unopenedPack(page, { coins })
    await page.goto("/profile?lang=en")
    // The coins have been read, so nothing else is coming into the list.
    await expect(page.locator("#p-coins .sk")).toHaveCount(0)
    await expect(page.locator("#p-coins li")).toHaveCount(1 + coins)
    await expect(page.locator("#p-coins li").first().getByRole("link")).toHaveAccessibleName(
      "Unopened Luster Coin Pack Open",
    )
    await expect(page.locator("#p-coins")).not.toContainText("No coins yet")
    await show(page, "Pulls")
    // The coin inside has arrived. Its row would give it away.
    await expect(page.locator("#p-pulls li")).toHaveCount(1)
    await expect(page.locator("#p-pulls")).not.toContainText("No pulls from this browser yet")
    await show(page, from)
    await (from === "Coins" ? packCard(page) : packRow(page)).click()

    await expect(page).toHaveURL((url) => url.pathname === "/")
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toHaveAttribute("data-opening-id", ticket)
    await pack.getByRole("button", { name: "Skip" }).click()
    const result = page.getByRole("dialog").filter({ has: page.locator(".result-card") })
    await result.getByRole("button", { name: "Close", exact: true }).click()
    await expect(result).toHaveCount(0)
    await page.locator('#main-navigation a[data-locale-path="/profile"]').click()
    await show(page, "Pulls")
    await expect(page.locator("#p-pulls li").getByRole("button")).toBeVisible()
    await expect(packLinks(page)).toHaveCount(0)
    nothingPaid()
  })

test("a press on a pack that another tab has just opened buys nothing", async ({ page }) => {
  const { nothingPaid } = await unopenedPack(page)
  await page.goto("/profile?lang=en")
  await expect(packCard(page)).toBeVisible()
  // The other tab's write has not been announced here yet.
  await page.evaluate((key) => localStorage.removeItem(key), purchaseKey(alice.address))
  await packCard(page).click()
  await expect(action(page)).toHaveAttribute("data-purchase-step", "ready")
  await expect(page.locator("#m-action .network-cost .sk")).toHaveCount(0)
  await expect(page.locator("dialog[open]")).toHaveCount(0)
  nothingPaid()
})

for (const change of ["another wallet", "sign-out"] as const)
  test(`a pack leaves Profile with its wallet (${change})`, async ({ page }) => {
    await unopenedPack(page)
    await page.goto("/profile?lang=en")
    await expect(packCard(page)).toBeVisible()
    if (change === "sign-out") {
      await leaveAccount(page)
      await expect(page.locator("#p-coins")).toContainText("Sign in to see your coins")
    } else {
      await changeWallet(page, changedWallet)
      await expect(page.locator("#p-coins")).toContainText("No coins yet")
    }
    await expect(packLinks(page)).toHaveCount(0)
  })

test("the display while the wallet is being decided", async ({ page }) => {
  const { inventory } = await unopenedPack(page, { coins: 1, history: true })
  const reply = Promise.withResolvers<void>()
  inventory.waiting = reply.promise
  const coins = page.locator("#p-coins")
  const pulls = page.locator("#p-pulls")
  const neutral = async () => {
    await expect.soft(page.locator("#p-wallet .wallet-id a")).toHaveCount(0, { timeout: 1_000 })
    await expect.soft(packLinks(page)).toHaveCount(0, { timeout: 1_000 })
    await expect.soft(coins.locator(".sk").first()).toHaveCount(1, { timeout: 1_000 })
    await expect.soft(pulls.locator(".sk").first()).toHaveCount(1, { timeout: 1_000 })
    await expect.soft(page.locator("#p-coins li button, #p-pulls li button")).toHaveCount(0, {
      timeout: 1_000,
    })
  }
  try {
    const read = page.waitForRequest("**/api/v3/inventory?*owner=*")
    await page.goto("/profile?lang=en")
    await read
    await expect(packLinks(page)).toHaveCount(2)
    await expect(pulls.locator("li button")).toHaveCount(1)
    await setLoading(page, true)
    await expect(packLinks(page)).toHaveCount(2)
    await changeWallet(page, { ...bob, address: null })
    await expect(page.locator("html")).toHaveAttribute("data-session", "unknown")
    await show(page, "Pulls")
    await neutral()
    const late = page.waitForResponse("**/api/v3/inventory?*owner=*")
    reply.resolve()
    expect(await (await late).finished()).toBeNull()
    await page.evaluate((key) => {
      const raw = localStorage.getItem(key)!
      const record = JSON.parse(raw)
      delete record.open
      localStorage.setItem(key, JSON.stringify(record))
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
      localStorage.setItem(key, raw)
    }, purchaseKey(alice.address))
    await neutral()
    await setLoading(page, false)
    await expect(page.locator("#p-wallet")).toContainText("Creating your wallet…")
    await neutral()

    await changeWallet(page, alice)
    await expect(coins.locator("li button")).toHaveCount(1)
    await expect(packLinks(page)).toHaveCount(2)
    await show(page, "Coins")
    await changeWallet(page, { ...bob, address: null })
    await expect(page.locator("#p-wallet")).toContainText("Creating your wallet…")
    await neutral()
    await changeWallet(page, bob)
    await expect(pulls).toContainText("No pulls from this browser yet")
    await expect(packLinks(page)).toHaveCount(0)

    await page.getByRole("button", { name: "Menu", exact: true }).click()
    await page.getByRole("menuitem", { name: "Language English" }).click()
    await page.getByRole("menuitem", { name: "日本語" }).click()
    await expect(drawLink(page)).toHaveAttribute("href", "/?lang=ja")
    await setLoading(page, true)
    await changeWallet(page, { ...alice, address: null })
    await expect(page.locator("#p-wallet .wallet-id .sk")).toBeVisible()
    await expect(drawLink(page)).toHaveText("今すぐ引く")
    await expect(drawLink(page)).toHaveAttribute("href", "/?lang=ja")
  } finally {
    reply.resolve()
  }
})

for (const wait of ["lock release", "time limit"] as const)
  test(`Your coins updates both panels when the result is saved after Profile opens (${wait})`, async ({
    context,
    page,
  }) => {
    const { nothingPaid } = await unopenedPack(page)
    await page.goto("/profile?lang=en")
    await packCard(page).click()
    const pack = page.getByRole("dialog", { name: "Open your pack" })
    await expect(pack).toBeVisible()
    const sameDocument = await markDocument(page)
    const key = purchaseKey(alice.address)
    const other = await context.newPage()
    await other.goto("/robots.txt")
    await other.evaluate(
      (key) =>
        new Promise<void>((held) => {
          void navigator.locks.request(`${key}:update`, () => {
            held()
            return new Promise<void>((release) => {
              window.addEventListener("release-test-lock", () => release(), { once: true })
            })
          })
        }),
      key,
    )
    await page.bringToFront()
    try {
      await pack.getByRole("button", { name: "Skip" }).click()
      const link = page.getByRole("link", { name: "Your coins" })
      await expect(link).toBeVisible()
      if (wait === "time limit") {
        // The result saves first, but another tab holds the lock ahead of Profile's read.
        await expect
          .poll(() =>
            other.evaluate(async (name) => {
              const { pending } = await navigator.locks.query()
              return pending?.some((lock) => lock.name === name)
            }, `${key}:update`),
          )
          .toBe(true)
        await other.evaluate((name) => {
          void navigator.locks.request(name, () => new Promise<void>(() => {}))
        }, `${key}:update`)
      }
      await link.click()
      await expect(page).toHaveURL((url) => url.pathname === "/profile")
      expect(await sameDocument()).toBe(true)
      await expect(packLinks(page)).toHaveCount(2)
      await other.evaluate(() => window.dispatchEvent(new Event("release-test-lock")))
      await expect
        .poll(() => page.evaluate((key) => !!JSON.parse(localStorage.getItem(key)!).open, key))
        .toBe(false)
      await expect(packLinks(page)).toHaveCount(0, {
        timeout: wait === "time limit" ? UPDATE_WAIT_MS + 3_000 : 3_000,
      })
      await expect(page.locator("#p-pulls li button")).toHaveCount(1)
      nothingPaid()
    } finally {
      await other.close()
    }
  })

test("opening the pack refreshes Coins even while the older list is still loading", async ({
  context,
  page,
}) => {
  await unopenedPack(page)
  const first = Promise.withResolvers<void>()
  const older = Promise.withResolvers<void>()
  const owned = "**/api/v3/inventory?*owner=*"
  const other = await context.newPage()
  await other.goto("/robots.txt")
  await page.bringToFront()
  let reads = 0
  await page.route(owned, async (route) => {
    const initial = ++reads === 1
    if (initial) {
      first.resolve()
      await older.promise
    }
    await route.fulfill({
      json: {
        index: {},
        items: initial ? [] : [{ serial: 10 }],
        total: initial ? 0 : 1,
        pages: 1,
      },
    })
  })
  try {
    await page.goto("/profile?lang=en")
    await first.promise
    await expect(packLinks(page)).toHaveCount(2)
    await other.evaluate((key) => {
      const record = JSON.parse(localStorage.getItem(key)!)
      delete record.open
      localStorage.setItem(key, JSON.stringify(record))
    }, purchaseKey(alice.address))
    await expect(packLinks(page)).toHaveCount(0)
    const coin = page.locator("#p-coins li button")
    await expect(coin).toBeVisible({ timeout: 3_000 })
    const late = page.waitForResponse(owned)
    older.resolve()
    expect(await (await late).finished()).toBeNull()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    await expect(coin).toBeVisible()
    await expect(packLinks(page)).toHaveCount(0)
  } finally {
    older.resolve()
  }
})

for (const event of ["storage", "pageshow"] as const)
  test(`a pack opened elsewhere leaves Profile (${event}), and a late coin list keeps it away`, async ({
    context,
    page,
  }) => {
    const { inventory } = await unopenedPack(page)
    const reply = Promise.withResolvers<void>()
    inventory.waiting = reply.promise
    try {
      await page.goto("/profile?lang=en")
      await expect(packCard(page)).toBeVisible()
      const opened = (key: string) => {
        const { open: _, ...rest } = JSON.parse(localStorage.getItem(key)!)
        localStorage.setItem(key, JSON.stringify(rest))
      }
      const key = purchaseKey(alice.address)
      if (event === "storage") {
        const other = await context.newPage()
        await other.goto("/robots.txt")
        await other.evaluate(opened, key)
      } else {
        await page.evaluate(opened, key)
        await page.evaluate(() =>
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
        )
      }
      await expect(packLinks(page)).toHaveCount(0)
      reply.resolve()
      await expect(page.locator("#p-coins")).toContainText("No coins yet")
      await expect(packLinks(page)).toHaveCount(0)
      await show(page, "Pulls")
      await expect(page.locator("#p-pulls li").getByRole("button")).toBeVisible()
      if (event === "pageshow") {
        await page.evaluate(
          ([key, result]) => {
            const record = JSON.parse(localStorage.getItem(key)!)
            record.results.unshift(result)
            localStorage.setItem(key, JSON.stringify(record))
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
          },
          [key, savedPurchase(alice.address, { ticket: "7".repeat(44), serial: 62 })] as const,
        )
        await expect(page.locator("#p-pulls li button")).toHaveCount(2)
      }
    } finally {
      reply.resolve()
    }
  })

test("a pack stays within reach while the coins cannot be read", async ({ page }) => {
  const { ticket, inventory } = await unopenedPack(page)
  inventory.unavailable = true
  await page.goto("/profile?lang=en")
  await expect(page.locator("#p-coins").getByRole("alert")).toBeVisible()
  await packCard(page).click()
  await expect(page.getByRole("dialog", { name: "Open your pack" })).toHaveAttribute(
    "data-opening-id",
    ticket,
  )
})
