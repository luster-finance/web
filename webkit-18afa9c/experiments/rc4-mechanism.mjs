import {chromium} from "/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs"
import {writeFile,readFile} from "node:fs/promises"
const ev='/tmp/lus121-motion.eZfZlU',origin=process.env.URL||'http://127.0.0.1:5200'
const script=await readFile('/tmp/lus121-home.fUpbKy/menu-onset.mjs','utf8')
const observe=Function('return ('+script.slice(script.indexOf('function observeTap'),script.indexOf('async function openSession'))+')')()
const b=await chromium.launch(),rows=[],samples=Number(process.env.N||30)
for(const mode of ['detached','in-flow-cache','small-native-control']){
 const c=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),p=await c.newPage(),cdp=await c.newCDPSession(p),templates={}
 for(const path of ['/market','/profile','/']){
  await p.goto(origin+path+'?lang=en',{waitUntil:'networkidle'})
  templates[path]=await p.locator('#content').evaluate(e=>e.outerHTML)
 }
 // Keep the same CSS, whole public body and document transition. No live React router in this diagnostic.
 const markup=await p.evaluate(()=>{const root=document.documentElement.cloneNode(true);root.querySelectorAll('script').forEach(s=>s.remove());return '<!DOCTYPE html>'+root.outerHTML})
 await p.route(origin+'/_mechanism',r=>r.fulfill({contentType:'text/html',body:markup}))
 await p.goto(origin+'/_mechanism',{waitUntil:'networkidle'})
 await p.evaluate(({templates,mode})=>{
  const root=document.documentElement
  const slots=Object.fromEntries(Object.entries(templates).map(([key,value])=>{const holder=document.createElement('template');holder.innerHTML=value;return [key,holder.content.firstElementChild]}))
  let current=document.querySelector('#content')
  slots['/']=current
  if(mode==='small-native-control')for(const el of Object.values(slots)){const heading=el.querySelector('h1');el.replaceChildren(heading)}
  if(mode==='in-flow-cache')for(const [key,el] of Object.entries(slots)){
   if(key==='/')continue
   el.removeAttribute('id')
   el.style.cssText='position:absolute;top:65px;visibility:hidden;pointer-events:none;view-transition-name:none'
   current.after(el)
  }
  document.addEventListener('click',e=>{
   const path=e.target.closest('#main-navigation a')?.dataset.localePath;if(!path)return
   e.preventDefault();e.stopImmediatePropagation()
   root.dataset.routeMotion='menu'
   const vt=document.startViewTransition(()=>{
    root.dataset.menuIncoming=''
    const next=slots[path]
    if(mode!=='in-flow-cache')current.replaceWith(next)
    else{
     current.removeAttribute('id');current.style.cssText='position:absolute;top:65px;visibility:hidden;pointer-events:none;view-transition-name:none'
     next.id='content';next.removeAttribute('style')
    }
    current=next
   });vt.finished.then(()=>{delete root.dataset.menuIncoming;delete root.dataset.routeMotion})
  },true)
 },{templates,mode})
 await cdp.send('Network.enable')
 await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:1875000,uploadThroughput:937500})
 await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
 for(let i=-3;i<samples;i++){const path=['/market','/profile','/'][(i+3)%3],now=Date.now(),onset=await p.evaluate(observe,{path,native:true});
  await p.waitForTimeout(Math.max(0,1200-(Date.now()-now)))
  rows.push({mode,i,path,onset,heading:await p.locator('#content h1').innerText()});await writeFile(ev+'/rc4-mechanism.json',JSON.stringify(rows,null,2))
 }
 await c.close()
}
await b.close()
