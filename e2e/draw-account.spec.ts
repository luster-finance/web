import { expect, type Page } from "@playwright/test"

import { clusters } from "../src/clusters"
import { drawIntentKey } from "../src/edition/draw-intent"
import { UPDATE_WAIT_MS } from "../src/gacha/purchase-record"
import { testChain } from "../tests/purchase-fixture"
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

async function changeWallet(page: Page, next: FixtureAccount) {
  await page.evaluate((next) => {
    localStorage.setItem("privy:draw-account-fixture", JSON.stringify(next))
    window.dispatchEvent(new Event("draw-account-test-changed"))
  }, next)
}

const drawLink = (page: Page) => page.locator("#content a[data-free-draw]").first()

for (const from of ["/market", "/profile", "/coins/10"]) {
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

for (const from of ["/market", "/profile", "/coins/10"])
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

for (const from of ["/", "/market", "/coins/10"]) {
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
  { from: "/coins/10", signedIn: false, leave: "Back", back: "Forward" },
  { from: "/profile", signedIn: true, leave: "Back", back: "the menu" },
  { from: "/market", signedIn: false, leave: "a coin", back: "the menu" },
  // Pressed before the page's scripts run, so Gacha opens as a new document.
  { from: "/coins/10", signedIn: true, leave: "the menu", back: "the menu", early: true },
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
  await page.goto("/coins/10?lang=en")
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
for (const [from, width] of [
  ["/"],
  ["/market"],
  ["/profile"],
  ["/coins/10"],
  ["/market", 320],
  ["/coins/10", 320],
] as const)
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
        if (seen) await expect(fee(page, from)).toHaveText(/^≈0\.\d+ SOL$/)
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

for (const from of ["Profile before its scripts", "the opening screen over Gacha"] as const)
  test(`a press on ${from} draws once and keeps the confirmation`, async ({ page }) => {
    const { control } = await serve(page, testChain({ buyer: a }))
    const calls = await installSession(page, alice, null)
    const scripts = Promise.withResolvers<void>()
    const early = from === "Profile before its scripts"
    // Profile stays on its way, also when Gacha asks for it ahead of the press.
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
        await page.goto("/profile?lang=en", { waitUntil: "commit" })
      } else await page.locator("#main-navigation").getByRole("link", { name: "Profile" }).click()
      const wallet = page.locator(`${early ? "" : "[data-route-skeleton] "}#p-wallet`)
      await expect(wallet.locator(".draw-cost-fee .sk")).toHaveCount(1)
      await wallet.locator("a[data-free-draw]").click({ noWaitAfter: true })
      await expect(page).toHaveURL("/?lang=en")
      scripts.resolve()
      await expect.poll(() => calls.signatures).toEqual([{ address: alice.address }])
      await expect(page.locator("html")).toHaveAttribute("data-draw-confirmation", "shown")
      expect(control.quoted).toEqual([BigInt(price)])
    } finally {
      scripts.resolve()
    }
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
    await expect(fee(page, "/market")).toHaveText(/^≈0\.\d+ SOL$/)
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
    await expect(fee(page, "/market")).toHaveText(/^≈0\.\d+ SOL$/)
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
  await expect(amount).toHaveText(/^≈0\.\d+ SOL$/)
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

for (const from of ["/market", "/profile", "/coins/10"])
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

for (const from of ["/market", "/profile", "/coins/10"]) {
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
      await expect(packLinks(page)).toHaveCount(0, { timeout: UPDATE_WAIT_MS + 3_000 })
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
