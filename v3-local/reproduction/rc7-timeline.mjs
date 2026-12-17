import {chromium} from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs'
import {writeFile} from 'node:fs/promises'
import {gzipSync} from 'node:zlib'
const pinned=process.argv[2]==='attached',label=pinned?'attached':'default'
const b=await chromium.launch(),ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),p=await ctx.newPage(),d=await ctx.newCDPSession(p)
await p.addInitScript(pinned=>{window.log=[];let eid=0;window.logAt=(name,a)=>{if(!window.arm)return;const t=performance.now(),tl=document.timeline.currentTime;const row={name,t,tl,ct:a?.currentTime,start:a?.startTime,pending:a?.pending,state:a?.playState};performance.mark('trial.'+name);window.log.push(row)}
const animate=Element.prototype.animate;Element.prototype.animate=function(...args){const a=animate.apply(this,args);if(this.matches('[data-menu-ghost]')){if(pinned)a.startTime=performance.now();window.oldAnim=a;window.logAt('attached',a);a.ready.then(()=>window.logAt('ready',a))}return a}
for(const m of ['pushState','replaceState']){const f=history[m].bind(history);history[m]=(...args)=>{const u=location.href,result=f(...args);if(location.href!==u)window.logAt('url',window.oldAnim);return result}}
document.addEventListener('luster-route',()=>window.logAt('route',window.oldAnim));},pinned)
await p.goto('http://127.0.0.1:5213/?lang=en',{waitUntil:'networkidle'});await p.waitForTimeout(1000)
await d.send('Network.enable');await d.send('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:1875000,uploadThroughput:937500});await d.send('Emulation.setCPUThrottlingRate',{rate:4})
const events=[];d.on('Tracing.dataCollected',v=>events.push(...v.value));let done=new Promise(r=>d.once('Tracing.tracingComplete',r))
for(const path of ['/market','/profile','/']){await p.evaluate(path=>document.querySelector('#main-navigation a[data-locale-path="'+path+'"]').click(),path);await p.waitForTimeout(1250)}
await d.send('Tracing.start',{categories:'devtools.timeline,blink.user_timing,cc,viz,disabled-by-default-devtools.screenshot',transferMode:'ReportEvents'})
const actions=[]
for(let i=0;i<9;i++){
 const path=['/market','/profile','/'][i%3]
 const action=await p.evaluate(path=>new Promise(resolve=>{
  window.arm=true;window.log=[];window.logAt('click');const t0=performance.now()
  document.querySelector('#main-navigation a[data-locale-path="'+path+'"]').click();window.logAt('returned',window.oldAnim)
  const frames=[];const tick=()=>{const a=window.oldAnim,css=a.effect?.target&&getComputedStyle(a.effect.target);window.logAt('raf',a);frames.push({t:performance.now(),op:css?.opacity,filter:css?.filter,ct:a.currentTime,pending:a.pending,tl:document.timeline.currentTime,start:a.startTime})
  if(performance.now()-t0<300){requestAnimationFrame(tick);return}window.arm=false;resolve({t0,path,frames,events:[...window.log]})};requestAnimationFrame(tick)
 }),path);actions.push(action);await p.waitForTimeout(950)
}
await d.send('Tracing.end');await done;await b.close()
await writeFile('rc7-timeline-'+label+'.json',JSON.stringify(actions,null,2))
await writeFile('rc7-trace-'+label+'.json.gz',gzipSync(JSON.stringify({traceEvents:events})))
