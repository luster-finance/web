import { chromium, webkit, devices } from "playwright"
import { readFile, mkdir } from "node:fs/promises"
const root = new URL("./",import.meta.url)
const asset = JSON.parse(await readFile(new URL("../fixtures/asset-62.json",root)))
const inventory = JSON.parse(await readFile(new URL("../fixtures/inventory-fixture.json",root)))
const events = {items:[62,15,10].map((serial,i)=>({kind:"settle",ok:true,serials:[serial],signature:"fixture-pull-"+serial,blockTime:Date.now()/1000-600*(i+1)})),pages:1}
const dir = new URL("../stills/",root).pathname
await mkdir(dir,{recursive:true})
for (const [engine,launcher] of [["chromium",chromium],["webkit",webkit]]) {
  const browser=await launcher.launch()
  for (const [size,viewport] of [["sp",{width:390,height:844}],["pc",{width:1440,height:900}]]) {
    for (const [side,port] of [["before",5194],["after",5196]]) {
      const context=await browser.newContext({...(size==="sp"&&engine==="webkit"?devices["iPhone 14"]:{}),viewport,deviceScaleFactor:1,locale:"en-US"})
      const page=await context.newPage()
      await page.route("**/api/v3/assets/62",r=>r.fulfill({json:asset}))
      await page.route("**/api/v3/inventory?**",r=>r.fulfill({json:inventory}))
      await page.route("**/api/v3/events?**",r=>r.fulfill({json:events}))
      await page.goto("http://127.0.0.1:"+port+"/?coin=62&lang=en")
      const dialog=page.getByRole("dialog",{name:"Wrenford Dragon Rider"})
      await dialog.waitFor()
      await page.locator(".ticker[data-mode=run]").waitFor()
      await page.screenshot({path:dir+[engine,size,side,"direct"].join("-")+".png"})
      await dialog.getByRole("button",{name:"Close",exact:true}).click()
      await dialog.waitFor({state:"hidden"})
      const ticker = page.locator(".ticker")
      await ticker.evaluate(async el=>{
        const animation=el.querySelector("ul").getAnimations()[0]
        animation.pause()
        animation.currentTime=1800
        await animation.ready
        await document.fonts.ready
      })
      await ticker.screenshot({path:dir+[engine,size,side,"ticker"].join("-")+".png"})
      await context.close()
    }
  }
  await browser.close()
}
