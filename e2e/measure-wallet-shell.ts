import { mkdir } from "node:fs/promises"

import { chromium, devices, webkit } from "@playwright/test"

const [url, name = "wallet-shell"] = process.argv.slice(2)
const origin = new URL(url ?? "").origin
if (new URL(origin).hostname !== "127.0.0.1")
  throw new Error("Use an isolated local design-review preview.")
const folder = "shots/lus-105/" + name
await mkdir(folder, { recursive: true })
const redaction = `
  .account-trigger > .data, .hamburger-account > .data,
  #p-wallet .wallet-address a, .deposit-copy code { font-size: 0 !important }
  .account-trigger > .data::after, .hamburger-account > .data::after,
  #p-wallet .wallet-address a::after, .deposit-copy code::after {
    content: "TEST…DEMO"; font-size: 13px;
  }
`
for (const [engine, browserType, profile] of [
  ["pc", chromium, { viewport: { width: 1440, height: 1000 } }],
  ["sp", webkit, devices["iPhone 14"]],
] as const) {
  const browser = await browserType.launch()
  for (const lang of ["en", "ja"] as const) {
    const prefix = folder + "/" + engine + "-" + lang
    const context = await browser.newContext({
      ...profile,
      recordVideo: { dir: prefix, size: profile.viewport },
    })
    await context.addInitScript(
      ({ redaction }) => {
        const css = document.createElement("style")
        css.textContent = redaction
        document.addEventListener("DOMContentLoaded", () => document.head.append(css), {
          once: true,
        })
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              if (!text) throw new Error("Empty address")
            },
          },
        })
        let walletSeen = false
        const frame = {
          blankAfterSignIn: 0,
          header: null as Element | null,
          provider: null as Element | null,
        }
        Object.assign(window, { walletFrame: frame })
        const sample = () => {
          const header = document.querySelector(".site-header")
          const signedIn = header?.querySelector(".account-trigger")
          if (signedIn && !walletSeen) {
            walletSeen = true
            frame.header = header
            frame.provider = document.querySelector("[data-fixture-provider], #privy-root")
          }
          if (walletSeen && !signedIn) frame.blankAfterSignIn++
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      },
      { redaction },
    )
    const page = await context.newPage()
    const errors: string[] = []
    const counts: Record<string, number> = {}
    let play = true
    page.on("pageerror", (error) => errors.push(error.name))
    page.on("response", (response) => {
      const request = response.request()
      const observed = new URL(request.url())
      if (observed.origin !== origin || !play) return
      const key =
        request.resourceType() === "document"
          ? "document"
          : request.headers().rsc === "1" || observed.pathname.endsWith(".rsc")
            ? "RSC GET"
            : observed.pathname === "/api/design-rpc"
              ? "RPC " + request.postDataJSON().method
              : request.method() === "GET" && observed.pathname.startsWith("/api/")
                ? observed.pathname + (observed.searchParams.has("owner") ? " (owner)" : "")
                : null
      if (key) counts[key] = (counts[key] ?? 0) + 1
    })
    const observed: {
      path: string
      title: string
      document: number
      header: boolean
      provider: boolean | null
      blankAfterSignIn: number
    }[] = []
    async function settle(path: string) {
      await page.waitForURL((here) => here.origin === origin && here.pathname === path)
      await page.locator(".account-trigger").waitFor()
      await page.waitForTimeout(450) // fixed observation window for both builds
      observed.push(
        await page.evaluate(() => {
          const { header, provider, blankAfterSignIn } = (
            window as Window & {
              walletFrame?: { header: Element; provider: Element | null; blankAfterSignIn: number }
            }
          ).walletFrame!
          return {
            path: location.pathname,
            title: document.title,
            document: performance.timeOrigin,
            header: header === document.querySelector(".site-header"),
            provider: provider
              ? provider === document.querySelector("[data-fixture-provider], #privy-root")
              : null,
            blankAfterSignIn,
          }
        }),
      )
    }
    async function go(path: string) {
      if (engine === "sp" && !(await page.locator("#header-menu").count()))
        await page.locator("#menu-toggle").click()
      await page.locator(`#main-navigation a[data-locale-path="${path}"]`).click()
      await settle(path)
    }
    try {
      await page.goto(origin + "/?review=signed-in&lang=" + lang)
      await page.locator(".review-note").waitFor()
      await settle("/")
      await page.screenshot({ path: prefix + ".png", scale: "css" })
      await go("/market")
      const link = page.locator('.market-catalog a.prize[href^="/coins/"]').first()
      const coinPath = new URL((await link.getAttribute("href"))!, origin).pathname
      await link.click()
      await settle(coinPath)
      await go("/profile")
      await page.goBack()
      await settle(coinPath)
      await page.goForward()
      await settle("/profile")
      await go("/")
      play = false
      const trigger = page.locator(".account-trigger")
      if (await trigger.count()) {
        await page.evaluate(() => scrollTo(0, 0))
        await trigger.click()
        const menu = page.locator("#account-menu")
        await menu.waitFor()
        await page.waitForTimeout(450)
        await page.screenshot({ path: prefix + "-menu.png", scale: "css" })
        await menu.getByRole("menuitem", { name: /Copy address|アドレスをコピー/ }).click()
        await trigger.locator(".copy-check").waitFor()
        await trigger.click()
        await menu.getByRole("menuitem", { name: /Add SOL|SOL を入れる/ }).click()
        await page.getByRole("dialog", { name: /Add SOL|SOL を入れる/ }).waitFor()
        await page.waitForTimeout(450)
      }
      if (errors.length) throw new Error("Uncaught browser errors in wallet shell")
    } finally {
      const video = page.video()
      await context.close()
      await video?.saveAs(prefix + ".webm")
      console.log(JSON.stringify({ engine, lang, counts, observed, errors }))
    }
  }
  await browser.close()
}
