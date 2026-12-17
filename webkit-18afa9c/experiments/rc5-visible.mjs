import {chromium} from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs'
import {writeFile} from 'node:fs/promises'
const [originA,originB,output]=process.argv.slice(2),b=await chromium.launch()
async function setup(url,split){
 const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),p=await ctx.newPage(),cdp=await ctx.newCDPSession(p)
await p.addInitScript(v=>{window.__trialSplit=v},split);await p.goto(url+'/?lang=en',{waitUntil:'networkidle'});await p.waitForTimeout(1500)
await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:1875000,uploadThroughput:937500});await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
await p.evaluate(()=>{for(const method of ['pushState','replaceState']){const f=history[method].bind(history);history[method]=(...args)=>{const old=location.href;const result=f(...args);if(location.href!==old)performance.mark('p.url');return result}}const orig=document.startViewTransition.bind(document);document.startViewTransition=fn=>{performance.mark('p.vt.start');const vt=orig(()=>{performance.mark('p.update.begin');try{return fn()}finally{performance.mark('p.update.end')}});vt.ready.then(()=>performance.mark('p.ready'));return vt};document.addEventListener('luster-route',()=>performance.mark('p.route'))})
return {ctx,p,url,split} }
async function action(p,path){
 return await p.evaluate(path=>new Promise(resolve=>{
  for(const m of performance.getEntriesByType('mark'))if(m.name.startsWith('p.')||m.name.startsWith('trial.'))performance.clearMarks(m.name)
  const a=document.querySelector('#main-navigation a[data-locale-path="'+path+'"]')
  performance.mark("p.click");const start=performance.now();a.click();let first=null,initial=null,actual=null,firstFrame=null,selected=null,effect=null
  function tick(){const t=performance.now()-start,old=document.getAnimations().find(a=>a.effect?.pseudoElement==='::view-transition-old(menu-outgoing)')
   const active=a.getAttribute('aria-current')==='page';firstFrame??={t,active};if(active&&selected===null)selected=t;
   if(old&&actual===null){if(first===null)first=t;const style=getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)'),op=Number(style.opacity),blur=Number(/blur\(([.\d]+)/.exec(style.filter)?.[1]||0)
    initial??={t,op,blur};if(op<1||blur>0){actual=t;effect={op,blur,domPath:location.pathname,heading:document.querySelector('#content h1')?.textContent}}}
   if((actual!==null&&selected!==null&&location.pathname===path)||t>3500)return resolve({first,actual,...effect,initial,firstFrame,selected})
   requestAnimationFrame(tick)
  }requestAnimationFrame(tick)
 }),path)
 }
const tabs=[await setup(originA,false),await setup(originB,true)],rows=[]
try{for(let i=-3;i<Number(process.env.N||30);i++){const path=['/market','/profile','/'][(i+3)%3];for(const tab of (i%2?tabs.slice().reverse():tabs)){
 const now=Date.now(),frame=await action(tab.p,path)
 await tab.p.waitForTimeout(Math.max(0,1200-(Date.now()-now)))
 rows.push({url:tab.url,split:tab.split,path,i,...frame,marks:await tab.p.evaluate(()=>performance.getEntriesByType('mark').filter(x=>x.name.startsWith('trial.')||x.name.startsWith('p.')).map(x=>[x.name,x.startTime-performance.getEntriesByName('p.click')[0].startTime])),reached:await tab.p.evaluate(()=>location.pathname)})
 await writeFile(output,JSON.stringify(rows,null,2))
}}}finally{await b.close()}
