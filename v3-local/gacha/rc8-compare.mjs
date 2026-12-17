import { chromium } from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs'
import {writeFile} from 'node:fs/promises'
import {gzipSync} from 'node:zlib'
const b=await chromium.launch(),tabs=[],runs=[]
for(const candidate of [false,true]){
 const c=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),p=await c.newPage(),d=await c.newCDPSession(p)
 await p.goto('http://127.0.0.1:5204/?lang=en',{waitUntil:'networkidle'})
 if(candidate) await p.addStyleTag({content:'.market .prize-img { content-visibility: auto }'})
 await p.waitForTimeout(1000)
 await d.send('Network.enable');await d.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:1875000,uploadThroughput:937500});await d.send('Emulation.setCPUThrottlingRate',{rate:4})
 await p.evaluate(()=>{const start=document.startViewTransition.bind(document);document.startViewTransition=fn=>{const v=start(()=>{performance.mark('case.update');const value=fn();performance.mark('case.updated');return value});v.ready.then(()=>performance.mark('case.ready'),()=>{});return v};document.addEventListener('luster-route',()=>performance.mark('case.commit'))})
 const events=[];d.on('Tracing.dataCollected',e=>events.push(...e.value));tabs.push({c,p,d,candidate,events})
}
async function nav(p,path,trace){
 return p.evaluate(({path,trace})=>new Promise(resolve=>{
  for(const m of performance.getEntriesByType('mark'))if(m.name.startsWith('case.'))performance.clearMarks(m.name)
  const a=document.querySelector('#main-navigation a[data-locale-path="'+path+'"]');performance.mark('case.tap');const t=performance.now();a.click()
  if(!trace){resolve();return}
  const frames=[];function tick(){const now=performance.now()-t,old=document.getAnimations().find(a=>a.effect?.pseudoElement==='::view-transition-old(menu-outgoing)');let op=null;if(old)op=Number(getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)').opacity)
  frames.push([now,op]);if((op!==null&&op<1)||now>3000){performance.mark('case.firstChange');resolve({actual:op===null?null:now,frames,marks:performance.getEntriesByType('mark').filter(m=>m.name.startsWith('case.')).map(m=>[m.name,m.startTime-t])});return}requestAnimationFrame(tick)}requestAnimationFrame(tick)
 }),{path,trace})
}
try{
 for(const s of tabs){for(const path of ['/market','/profile','/']){await nav(s.p,path,false);await s.p.waitForTimeout(1200)}}
 for(let i=0;i<Number(process.env.N||12);i++){
 const order=i%2?[...tabs].reverse():tabs
 for(const s of order){
  await nav(s.p,'/profile',false);await s.p.waitForTimeout(1200)
  s.events.length=0;const end=new Promise(r=>s.d.once('Tracing.tracingComplete',r))
  await s.d.send('Tracing.start',{categories:'devtools.timeline,blink.user_timing,viz',transferMode:'ReportEvents'})
  const frame=await nav(s.p,'/',true);await s.p.waitForTimeout(150)
  await s.d.send('Tracing.end');await end
  const mark=s.events.find(e=>e.name==='case.tap'),ready=s.events.find(e=>e.name==='case.ready'),update=s.events.find(e=>e.name==='case.update')
  const cost={};for(const name of ['UpdateLayoutTree','Layout','PrePaint','Paint','Layerize']){const phases=s.events.filter(e=>e.tid===mark.tid&&e.name===name&&e.dur&&e.ts>=update.ts&&e.ts<ready.ts);cost[name]=phases.reduce((v,e)=>v+e.dur/1000,0)}
  const draw=s.events.filter(e=>e.name==='Display::DrawAndSwap'&&e.ts>=mark.ts).map(e=>(e.ts-mark.ts)/1000)
  runs.push({i,candidate:s.candidate,...frame,cost,draw,path:await s.p.evaluate(()=>location.pathname)})
  if(i===0)await writeFile('rc8-'+s.candidate+'-trace.json.gz',gzipSync(JSON.stringify({traceEvents:s.events})))
  await writeFile('rc8-compare.json',JSON.stringify(runs,null,2));await s.p.waitForTimeout(900)
 }
 }
}finally{await b.close()}
