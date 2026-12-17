import { chromium } from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs'
import {writeFile} from 'node:fs/promises'
import {gzipSync} from 'node:zlib'
const b=await chromium.launch(),ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),p=await ctx.newPage(),cdp=await ctx.newCDPSession(p)
await p.addInitScript(()=>window.__trialSplit=true)
await p.goto('http://127.0.0.1:5210/market?lang=en',{waitUntil:'networkidle'})
await p.locator('.account .sign-in').waitFor()
await p.addStyleTag({content:'.market-catalog:before,.profile:before{content:"";position:absolute;top:140px;left:120px;width:48px;height:48px;background:#f00;z-index:20}.profile:before{background:#0f0}'})
await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:1875000,uploadThroughput:937500});await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
const trace=[]
cdp.on('Tracing.dataCollected',v=>trace.push(...v.value))
const ended=new Promise(r=>cdp.once('Tracing.tracingComplete',r))
await cdp.send('Tracing.start',{categories:'blink.user_timing,devtools.timeline,cc,viz,benchmark,disabled-by-default-devtools.screenshot',transferMode:'ReportEvents'})
await p.evaluate(async()=>{
 await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
 const a=document.querySelector('#main-navigation a[data-locale-path="/profile"]')
 performance.mark('trial.click');a.click()
 await new Promise(resolve=>{function check(){const old=document.getAnimations().some(x=>x.effect?.pseudoElement==='::view-transition-old(menu-outgoing)')
 if(old&&Number(getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)').opacity)<1){performance.mark('trial.changed');resolve()}else requestAnimationFrame(check)}requestAnimationFrame(check)})
})
await p.waitForFunction(()=>location.pathname==='/profile'&&!document.documentElement.dataset.routeMotion)
await cdp.send('Tracing.end');await ended;await b.close()
await writeFile('rc5-one-trace.json.gz',gzipSync(JSON.stringify({traceEvents:trace})))
