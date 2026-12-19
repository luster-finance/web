import {chromium} from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/playwright/index.mjs';
import {writeFile} from 'node:fs/promises';
const d=process.argv[2];const b=await chromium.launch();const results=[];
try{for(let i=0;i<5;i++)for(const side of (i%2?['candidate','base']:['base','candidate'])){
 const base='http://127.0.0.1:'+(side==='base'?15331:15332);
 const ctx=await b.newContext({locale:'en-US',viewport:{width:390,height:844},isMobile:false,hasTouch:false,deviceScaleFactor:1});
 await ctx.tracing.start({screenshots:true,snapshots:true,sources:false});
 const p=await ctx.newPage(),cdp=await ctx.newCDPSession(p);
 await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:1.6*1024*1024/8,uploadThroughput:750*1024/8});await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
 await p.addInitScript(()=>{
  const events=[],shifts=[];
  const describe=n=>n instanceof Element?[n.tagName,n.id,n.className,n.getAttribute('data-rate'),n.getAttribute('data-serial'),n.getAttribute('data-signature')].filter(Boolean).join('.'):null;
  const chain=el=>{const parents=[];for(let d=0;el&&d<5;d++,el=el.parentElement)parents.push(describe(el));return parents};
  const log=(event,detail)=>{if(events.length<6000)events.push([performance.now(),event,detail])};
  const parent=n=>n instanceof Element?n:n?.parentElement;
  new PerformanceObserver(l=>{for(const e of l.getEntries()){if(e.hadRecentInput)continue;shifts.push({at:e.startTime,value:e.value,sources:(e.sources||[]).map(s=>({hierarchy:chain(parent(s.node)),text:s.node?.textContent?.trim().slice(0,200),prev:s.previousRect?.toJSON(),next:s.currentRect?.toJSON(),html:parent(s.node)?.outerHTML?.slice(0,700)})),menu:document.querySelector('#content')?.dataset.routeEnter??null,dialog:document.querySelector('dialog[open]')?.className??null})}}).observe({type:'layout-shift',buffered:true});
  document.addEventListener('load',e=>{const t=e.target;if(t instanceof HTMLElement)log('load',describe(t)+':'+(t.getAttribute('src')||t.getAttribute('href')||'').slice(0,130))},true);
  document.addEventListener('DOMContentLoaded',()=>log('DOMContentLoaded',''));window.addEventListener('load',()=>log('window load',''));
  document.fonts.addEventListener('loadingdone',e=>log('font loaded',e.fontfaces.map(f=>f.family)));
  new MutationObserver(rows=>{for(const m of rows){if(m.target instanceof HTMLScriptElement)continue;log('mutation',[m.type,chain(parent(m.target)).slice(0,3),m.attributeName,[...m.addedNodes].slice(0,3).map(n=>describe(parent(n)))])}}).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['open','class','data-route-enter','style']});
  window.coldEvidence={shifts,events};
 });
 const response=await p.goto(base+'/?coin=62',{waitUntil:'networkidle'});
 await p.waitForFunction(()=>!document.querySelector('main .sk,dialog .sk'));await p.waitForTimeout(1500);
 const data=await p.evaluate(()=>({...window.coldEvidence,resources:performance.getEntriesByType('resource').map(x=>[x.startTime,x.responseEnd,x.name]),lang:document.documentElement.lang,title:document.title}));
 const total=data.shifts.reduce((n,x)=>n+x.value,0),name=side+'-'+i;
 await writeFile(d+'/'+name+'.json',JSON.stringify(data,null,1));
 if(total>=.01){await p.screenshot({path:d+'/'+name+'.png'});await ctx.tracing.stop({path:d+'/'+name+'-trace.zip'})}else{await ctx.tracing.stop()}
 results.push({side,i,status:response.status(),browser:b.version(),total,shifts:data.shifts.length,menu:data.shifts.map(x=>x.menu)});await writeFile(d+'/results.json',JSON.stringify(results,null,2));await ctx.close();
 }}finally{await b.close()}
