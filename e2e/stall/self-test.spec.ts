import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { expect, test } from "@playwright/test"

import { processes, record, watch } from "./record"

// The record must tell a page that runs forever from one that waits, before anything is read from it.
const script = `/* the page's own script */
function spinsForever(from) { let n = from; for (;;) n = (n + 1) % 1000; }
function waitsForever() { for (;;) try { const r = new XMLHttpRequest(); r.open("GET", "/never", false); r.send() } catch {} }
`
let server: Server
let origin = ""
test.beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/never") return
    const page = request.url === "/"
    response.writeHead(200, { "content-type": page ? "text/html" : "text/javascript" })
    response.end(page ? `<h1>page</h1><script src="/app.js"></script>` : script)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})
test.afterAll(() => void (server.closeAllConnections(), server.close()))

// The page of the test before may still be ending.
test.beforeEach(({ browser }) =>
  expect
    .poll(
      () =>
        browser.isConnected() && processes().filter(({ kind }) => /WebProcess/.test(kind)).length,
      { timeout: 15_000 },
    )
    .toBeLessThan(1),
)

for (const kind of ["loop", "wait"] as const)
  test(`a page that stops by a ${kind}`, async ({ page }) => {
    await page.goto(origin)
    const watching = watch(page, `self-test ${kind}`, 1000, 4000)
    await page.evaluate(
      (kind) => void setTimeout(kind === "loop" ? "spinsForever(7)" : "waitsForever()", 100),
      kind,
    )
    const got = await watching.done
    expect(got?.back).toBe(false)
    const web = got!.mains.filter((main) => /WebProcess/.test(main.kind))
    expect(web.map((main) => main.verdict).filter((verdict) => verdict !== "wait")).toEqual(
      kind === "loop" ? ["loop"] : [],
    )
    const names = web.map((main) => main.stacks).join("\n")
    expect(names).toContain(kind === "loop" ? "spinsForever" : "waitsForever")
    expect(names).toContain("/app.js")
  })

test("a page that answers is not recorded", async ({ page }) => {
  await page.goto(origin)
  const watching = watch(page, "self-test none", 500, 4000)
  await page.waitForTimeout(6000)
  expect(await watching.stop()).toBeUndefined()
  for (const main of await record("self-test idle")) expect(main.verdict, main.kind).toBe("wait")
})
