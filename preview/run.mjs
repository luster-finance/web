import { chromium, webkit, devices } from "playwright"
import assert from "node:assert/strict"
import {mkdir,writeFile} from "node:fs/promises"
const base=process.argv[2]
const sha=process.argv[3]
const version=process.argv[4]
const dir=new URL("./artifacts/preview-full/",import.meta.url).pathname
await mkdir(dir,{recursive:true})
const results=[]
for(const [engine,launcher,options] of [
  ["chromium",chromium,{viewport:{width:1440,height:900}}],
  ["webkit",webkit,{...devices["iPhone 14"],viewport:{width:390,height:844}}]
]){
  const browser=await launcher.launch()
  const page=await browser.newPage({...options,locale:"en-US"})
  const errors=[]
  const failed=[]
  page.on("console",message=>{if(message.type()==="error")errors.push({type:"console",message:message.text()})})
  page.on("pageerror",error=>errors.push({type:"exception",message:error.message}))
  page.on("response",response=>{if(new URL(response.url()).origin===base && response.status()>=400)failed.push({url:response.url(),status:response.status()})})
  const record=async(name,path)=>{
    if(path)await page.waitForURL(u=>u.origin===base && u.pathname===path)
    assert.equal(new URL(page.url()).origin,base)
    const main=page.locator("main").first()
    await main.waitFor()
    const body = (await main.innerText()).trim().slice(0,180)
    assert.ok(body.length>10)
    await page.screenshot({path:dir+engine+"-"+name+".png"})
    results.push({engine,version:browser.version(),name,url:page.url(),body})
  }
  const metadata=await (await page.request.get(base+"/__pr-preview")).json()
  assert.ok(Object.values(metadata).includes(sha),JSON.stringify(metadata))
  assert.ok(Object.values(metadata).includes(version),JSON.stringify(metadata))
  const direct=page.getByRole("dialog",{name:"Wrenford Dragon Rider"})
  await page.goto(base+"/?coin=62&lang=en")
  await direct.waitFor()
  await page.locator(".ticker[data-mode=run]").waitFor()
  await record("direct","/")
  await direct.getByRole("button",{name:"Close",exact:true}).click()
  await direct.waitFor({state:"hidden"})
  await record("gacha","/")
  const ticker=page.locator(".ticker")
  const hit=await ticker.evaluate(async view=>{
    const track=view.querySelector("ul")
    const animation=track.getAnimations()[0]
    animation.pause()
    await animation.ready
    const b=view.getBoundingClientRect()
    const x=b.left+60,y=b.top+25
    const target=document.elementFromPoint(x,y)?.closest("button.pull")
    return {x,y,name:target?.querySelector("b")?.textContent}
  })
  assert.ok(hit.name,JSON.stringify(hit))
  if(options.hasTouch)await page.touchscreen.tap(hit.x,hit.y)
  else await page.mouse.click(hit.x,hit.y)
  const pull=page.getByRole("dialog",{name:hit.name})
  await pull.waitFor()
  await record("pull-sheet","/")
  await pull.getByRole("button",{name:"Close",exact:true}).click()
  await pull.waitFor({state:"hidden"})
  const nav=page.getByRole("navigation",{name:"Main"})
  const menu=page.getByRole("button",{name:"Menu",exact:true})
  const open=async()=>{
    if(!(await nav.isVisible())) await menu.click()
  }
  if (await menu.isVisible()) {
    await menu.click()
    await page.locator("#menu-toggle[aria-expanded=true]").waitFor({timeout:5000})
    await page.locator("#header-menu .pref-trigger").waitFor()
    await page.locator("#header-menu").evaluate(async el => {
      await new Promise(requestAnimationFrame)
      await Promise.allSettled(el.getAnimations({subtree:true}).map(a=>a.finished))
    })
    await record("hamburger","/")
    await page.keyboard.press("Escape")
    await page.locator("#header-menu").waitFor({state:"hidden"})
  }
  await open()
  await nav.getByRole("link",{name:"Market",exact:true}).waitFor()
  await record("menu","/")
  await nav.getByRole("link",{name:"Market",exact:true}).click()
  await page.locator("#coin-grid .prize").first().or(page.locator(".prize[data-serial='62']")).first().waitFor()
  await record("market","/market")
  await page.locator(".prize[data-serial='62']").click()
  await page.locator("#coin-page h1").waitFor()
  await record("coin","/coins/62")
  for(const name of ["Proof","Activity","Details"]) {
    await page.getByRole("tab",{name,exact:true}).click()
    assert.ok((await page.getByRole("tabpanel").innerText()).trim().length)
  }
  await open()
  await nav.getByRole("link",{name:"Profile",exact:true}).click()
  await page.locator("#p-wallet").waitFor()
  await record("profile","/profile")
  await open()
  await nav.getByRole("link",{name:"Gacha",exact:true}).click()
  await page.locator("#m-action").waitFor()
  await record("home-return","/")
  await page.goto(base+"/trade-demo?lang=en")
  await record("trade-demo","/trade-demo")
  results.push({engine,errors,failed,metadata})
  await writeFile(dir+"report.json",JSON.stringify(results,null,2))
  await browser.close()
  assert.deepEqual(errors,[])
  assert.deepEqual(failed,[])
}
