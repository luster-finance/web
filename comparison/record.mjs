import { chromium, webkit, devices } from "playwright"
import { writeFile, readFile, mkdir, rename } from "node:fs/promises"
import { join } from "node:path"

const folder = new URL("./media/", import.meta.url).pathname
await mkdir(folder, {recursive:true})
const asset = JSON.parse(await readFile(new URL("../fixtures/asset-62.json", import.meta.url)))
const inventory = JSON.parse(await readFile(new URL("../fixtures/inventory-fixture.json", import.meta.url)))
const selected = process.argv.slice(2)
for (const [engine, launcher] of Object.entries({chromium,webkit})) {
  if (selected.length && !selected.includes(engine)) continue
  const browser = await launcher.launch()
  for (const [size, viewport] of Object.entries({sp:{width:390,height:844},pc:{width:1440,height:900}})) {
    const repeat = 1
    for (let trial = 0; trial < repeat; trial++) {
      const sides = trial % 2 === 0 ? ["before","after"] : ["after","before"]
      for (const side of sides) {
        const name = [engine,size,side,trial+1].join("-")
        const port = side==="before" ? 5194 : 5196
        const profile = size==="sp" && engine==="webkit" ? devices["iPhone 14"] : {}
        const context = await browser.newContext({...profile,viewport,deviceScaleFactor:1,locale:"en-US",recordVideo:trial===0?{dir:folder,size:viewport}:undefined})
        const page = await context.newPage()
        const pageErrors = []
        page.on("pageerror",error=>pageErrors.push(error.message))
        const cdp = engine==="chromium" ? await context.newCDPSession(page) : undefined
        if (cdp) {
          await cdp.send("Network.enable")
          await cdp.send("Network.setCacheDisabled",{cacheDisabled:true})
          await cdp.send("Network.emulateNetworkConditions",{offline:false,latency:150,downloadThroughput:1.6*1024*1024/8,uploadThroughput:750*1024/8})
          await cdp.send("Emulation.setCPUThrottlingRate",{rate:4})
        }
        await page.route("**/*", async (route) => {
          // WebKit has no CDP. Impose the same fixed request delay on both builds.
          if (engine==="webkit") await new Promise(resolve=>setTimeout(resolve,150))
          if (route.request().url().includes("/api/v3/events?")) {
            await route.fulfill({json:{items:[62,15,10].map((serial,i)=>({kind:"settle",ok:true,serials:[serial],signature:"compare-pull-"+serial,blockTime:Math.floor(Date.now()/1000)-600*(i+1)})),pages:1}})
          } else if (route.request().url().endsWith("/api/v3/assets/62")) {
            await route.fulfill({json:asset})
          } else if (route.request().url().includes("/api/v3/inventory?")) {
            await route.fulfill({json:inventory})
          } else await route.continue()
        })
        await page.addInitScript(()=>{
          const evidence = {support:PerformanceObserver.supportedEntryTypes.includes("layout-shift"),shifts:[],cycle:null}
          window.tickerEvidence = evidence
          const box = r => [r.x,r.y,r.width,r.height]
          if (evidence.support) new PerformanceObserver(list => {
            for (const e of list.getEntries()) evidence.shifts.push({
              time:e.startTime, value:e.value, input:e.hadRecentInput,
              sources:e.sources.map(s=>({tag:s.node?.tagName,parent:s.node?.parentElement?.id,signature:s.node?.dataset?.signature,before:box(s.previousRect),after:box(s.currentRect)}))
            })
          }).observe({type:"layout-shift",buffered:true})
          const raf = () => new Promise(requestAnimationFrame)
          const wait = async () => {
            let track
            while (!(track=document.querySelector(".ticker[data-mode=run] #m-recent"))) await raf()
            const ids = new WeakMap([...track.children].map((el,i)=>[el,i]))
            const snapshot = time => {
              const clip=track.parentElement.getBoundingClientRect()
              return {
                time, animationTime:track.getAnimations()[0]?.currentTime,
                transform:getComputedStyle(track).transform, clip:box(clip),
                cards:[...track.children].map(el=>{
                  const r=el.getBoundingClientRect()
                  const l=Math.max(clip.left,r.left), t=Math.max(clip.top,r.top)
                  return {id:ids.get(el),signature:el.dataset.signature,rect:box(r),visible:[l,t,Math.max(0,Math.min(clip.right,r.right)-l),Math.max(0,Math.min(clip.bottom,r.bottom)-t)]}
                })
              }
            }
            const first = track.firstElementChild
            let previous = snapshot(await raf())
            let removal = null
            const m = new MutationObserver(entries => {
              const removed=entries.flatMap(e=>[...e.removedNodes]).filter(n=>n instanceof HTMLElement)
              if (removed.length) removal={time:performance.now(),removed:removed.map(e=>e.dataset.signature),animationTime:track.getAnimations()[0]?.currentTime}
            })
            m.observe(track,{childList:true})
            while (first.isConnected) {
              const current = snapshot(await raf())
              if (!first.isConnected) {
                evidence.cycle = {previous,current,removal}
                break
              }
              previous=current
            }
            m.disconnect()
          }
          void wait()
        })
        try {
          await page.goto("http://127.0.0.1:"+port+"/?coin=62&lang=en",{waitUntil:"domcontentloaded",timeout:90000})
          await page.getByRole("dialog",{name:"Wrenford Dragon Rider"}).waitFor({timeout:90000})
          await page.waitForFunction(()=>window.tickerEvidence?.cycle,{},{timeout:90000})
          if (trial===0) await page.screenshot({path:join(folder,name+".png")})
          const data = await page.evaluate(()=>window.tickerEvidence)
          const cls = data.support ? data.shifts.filter(e=>!e.input).reduce((sum,e)=>sum+e.value,0) : null
          const { previous,current } = data.cycle
          const expected = (current.time-previous.time)*0.04
          const errors = previous.cards.filter(c=>c.visible[2]>0).filter(c=>current.cards.some(a=>a.id===c.id)).map(c=>current.cards.find(a=>a.id===c.id).rect[0]-c.rect[0]+expected)
          await writeFile(join(folder,name+".json"),JSON.stringify({name,engine,version:browser.version(),viewport,cls,pageErrors,expected,errors,...data},null,2))
          console.log(JSON.stringify({name,version:browser.version(),cls,expected,errors,pageErrors}))
          await page.getByRole("dialog").getByRole("button",{name:"Close",exact:true}).click()
          await page.locator(".ticker").scrollIntoViewIfNeeded()
          await page.waitForTimeout(1400)
        } finally {
          const video=page.video()
          await context.close()
          if (video) await rename(await video.path(),join(folder,name+".webm"))
        }
      }
    }
  }
  await browser.close()
}
