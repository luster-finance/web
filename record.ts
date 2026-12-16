// Records the same presses on one build with RTT 150 ms and CPU 4x, for a before/after video.
import { chromium, devices } from "/Users/asumayamada/orca/workspaces/web/lus-115-view-transitions/node_modules/@playwright/test"
const [origin, out, width] = [process.argv[2]!, process.argv[3]!, Number(process.argv[4])]
const phone = width < 640
const size = { width, height: phone ? 844 : 900 }
const b = await chromium.launch()
const c = await b.newContext({ ...(phone ? { ...devices["iPhone 14"], defaultBrowserType: undefined } : {}), viewport: size, recordVideo: { dir: out + "-raw", size } } as any)
const p = await c.newPage()
await p.goto(origin + "/?lang=ja"); await p.waitForTimeout(2500)
const s = await c.newCDPSession(p)
await s.send("Network.enable"); await s.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: -1, uploadThroughput: -1 }); await s.send("Emulation.setCPUThrottlingRate", { rate: 4 })
await p.waitForTimeout(3000)
const go = async (path: string) => { const bx = (await p.locator(`#main-navigation a[data-locale-path="${path}"]`).boundingBox())!; await p.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2); await p.waitForTimeout(1400) }
for (const path of ["/market", "/profile", "/", "/market", "/profile", "/"]) await go(path)
await p.locator(".prizes .prize").first().click(); await p.waitForTimeout(1400); await p.goBack(); await p.waitForTimeout(1400)
const v = p.video(); await c.close(); await v!.saveAs(out + ".webm"); await b.close()
