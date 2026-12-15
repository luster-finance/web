import { chromium } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
const [origin, out, ...paths] = process.argv.slice(2)
if (!origin || !out || !paths.length) throw new Error("Usage: browser.ts origin out path ...")
await mkdir(out, {recursive:true})
const browser = await chromium.launch()
const results = []
for (const width of [1440,390]) {
  for (const [i,path] of paths.entries()) {
    const context = await browser.newContext({locale:"en-US",viewport:{width,height:width===390?844:900},isMobile:width===390,hasTouch:width===390})
    const page = await context.newPage()
    const consoleMessages = [], failed = [], httpErrors = [], outside = [], writes = []
    page.on("console", event => {if (["warning","error"].includes(event.type())) consoleMessages.push([event.type(),event.text()])})
    page.on("pageerror", error => consoleMessages.push(["pageerror",error.message]))
    page.on("requestfailed", request => failed.push([request.url(),request.failure()?.errorText]))
    page.on("response", response => {if (response.status()>=400) httpErrors.push([response.status(),response.url()])})
    page.on("request", request => {
      if(new URL(request.url()).origin!==origin) outside.push(request.url())
      if(!["GET","HEAD"].includes(request.method())) writes.push([request.method(),request.url()])
    })
    const response = await page.goto(origin+path,{waitUntil:"networkidle"})
    await page.locator("main").first().waitFor({state:"visible",timeout:5000}).catch(()=>{})
    const result={width,path,url:page.url(),status:response?.status(),
      heading:await page.locator("h1").allTextContents(),
      main:(await page.locator("#content, main").first().innerText({timeout:1000}).catch(()=>page.locator("body").innerText())).slice(0,900),
      links:await page.locator("nav a").evaluateAll(links=>links.map(a=>[a.textContent?.trim(),a.getAttribute("href")])),
      consoleMessages, failed, httpErrors, outside, writes}
    const screenshot=`${out}/${width}-${i}.png`
    await page.screenshot({path:screenshot,animations:"disabled"})
    results.push({...result,screenshot})
    await context.close()
  }
}
await browser.close()
await writeFile(out+"/browser.json",JSON.stringify(results,null,2)+"\n")
console.log(JSON.stringify(results.map(({width,path,status,heading,main,consoleMessages,failed,httpErrors,outside,writes})=>({width,path,status,heading,body:main.slice(0,100),consoleMessages,failed,httpErrors,outside,writes})),null,2))
