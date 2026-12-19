import {chromium} from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/playwright/index.mjs'
import sharp from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/sharp/dist/index.cjs'
import {readFile,writeFile} from 'node:fs/promises'
import {dirname} from 'node:path'
import {loadavg} from 'node:os'
const mode=process.argv[2],out=process.argv[3],n=Number(process.env.N??30),boot=process.env.CANDIDATE_BOOT?await readFile(process.env.CANDIDATE_BOOT,'utf8'):null
if(!out||!['clean','record'].includes(mode))throw Error('Usage: node measure.mjs clean|record result.json')
const input=process.env.INPUT||'tap'; const traceEnabled=process.env.TRACE==='1'; const filterControl=process.env.FILTER_CONTROL==='1'
if(!['tap','click'].includes(input)) throw Error('Invalid input')
const b=await chromium.launch(), bVersion=b.version(), rows=[],paths=['/market','/profile','/'],head={'/':'Luster Coin Pack','/market':'Market','/profile':'Profile'},colors={'/':[0,180,0],'/market':[0,0,220],'/profile':[220,0,0]}
const dist=(a,b)=>a.reduce((sum,x,i)=>sum+Math.abs(x-b[i]),0)/a.length
async function setup(k,rtt,cpu){
 const url='http://127.0.0.1:15330', marker=k==='before'?'B_wn58C7.css':'BKJ3Ppn4.css';
 const versions={before:['013949c77ea95e5bc37c677f1f7634ca5c357c74','8f66bde9-c9f6-403c-bd25-b0445f78fba4'],after:['0527a69a9e23f1fa3f0e46c899870e7ee52fd711','cb9965f8-8483-476a-a984-0e4f311c5a85']};
 const c=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await c.route(u=>u.origin===url,r=>r.continue({headers:{...r.request().headers(),'x-lus128-side':k}}));
 if(k==='after'){const fingerprint=await (await c.request.get(url+'/__pr-preview',{headers:{'x-lus128-side':k}})).json();
 if(fingerprint.sha!==versions[k][0]||fingerprint.version!==versions[k][1])throw Error('wrong version: '+JSON.stringify(fingerprint));}
 const p=await c.newPage(),cdp=await c.newCDPSession(p),log=[],errors=[],s={k,url,c,p,cdp,log,errors,frames:[],caps:{},hold:false}
 p.on('request',r=>log.push([r.resourceType(),r.url()]));p.on('pageerror',e=>errors.push(String(e)));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())})
 await p.goto(url+'/?lang=en',{waitUntil:'networkidle'})
 if(!(await p.content()).includes(marker)) {
  throw Error('Public HTML did not match the requested release asset marker')
 }
 await p.waitForTimeout(1500)
 if(filterControl && k==='after') await p.addStyleTag({content:'#content { filter: none !important }'})
 await p.evaluate(()=>{window.cls=0;new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.cls+=e.value}).observe({type:'layout-shift',buffered:true})})
 if(mode==='record'){
  await p.addStyleTag({content:'#content h1{position:relative} #content h1::after{content:"";position:absolute;left:1px;top:1px;width:18px;height:14px;background:rgb(0,180,0);z-index:5;pointer-events:none} #content .profile h1::after{background:rgb(220,0,0)} #content .market-catalog h1::after{background:rgb(0,0,220)}'})
  await p.evaluate(()=>{const e=document.createElement('span');e.id='record-phase';Object.assign(e.style,{position:'fixed',top:'2px',left:'2px',width:'12px',height:'12px',background:'#f0f',zIndex:'99999',pointerEvents:'none'});document.body.append(e)})
  cdp.on('Page.screencastFrame',f=>{void cdp.send('Page.screencastFrameAck',{sessionId:f.sessionId}).catch(()=>{});if(s.hold)s.frames.push({ts:f.metadata.timestamp*1000,data:f.data})})
 }
 await cdp.send('Network.enable');if(rtt)await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:rtt,downloadThroughput:1875000,uploadThroughput:937500});if(cpu!==1)await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});return s
}
async function geom(p){return p.evaluate(()=>{const h=[...document.querySelectorAll('#content h1')].find(x=>x.checkVisibility()).getBoundingClientRect();return {x:Math.round(h.x+10),y:Math.round(h.y+8)}})}
function colorMatches(x,path){const [r,g,b]=x;return path==='/'?g>r+18&&g>b+18:path==='/profile'?r>g+18&&r>b+18:b>r+18&&b>g+18}
async function decode(s,row,src,dst,tab){
 const coord=s.caps[dst],frames=[]
 for(const f of s.frames){
  const {data,info}=await sharp(Buffer.from(f.data,'base64')).removeAlpha().raw().toBuffer({resolveWithObject:true});if(info.width!==390||info.height!==844)continue
  const pix=(x,y)=>{const i=(Math.round(y)*390+Math.round(x))*info.channels;return Array.from(data.subarray(i,i+3))}
  const region=[],pill=[]
  // Compare solid areas of the selected pill to the surrounding background inside the same link.
  // The touch overlay covers both; the pill is still visible underneath it.
  for(let y=tab.y+4;y<tab.y+tab.h-4;y+=2) {
   for(let x=tab.x+4;x<tab.x+tab.w-4;x+=2) region.push(...pix(x,y))
  }
  for(const y of [.35,.50,.65].map(fraction=>tab.y+tab.h*fraction)) {
   for(const [inside,outside] of [[tab.x+12,tab.x-5],[tab.x+tab.w-12,tab.x+tab.w+5]]) {
    const fg=pix(inside,y),bg=pix(outside,y)
    pill.push(...fg.map((value,i)=>value-bg[i]))
   }
  }
  frames.push({reference:!!f.reference,dt:f.ts-row.epoch,old:pix(s.caps[src].x,s.caps[src].y),next:pix(coord.x,coord.y),phase:pix(8,8),region,pill})
 }

 const pre=frames.find(f=>f.reference&&f.dt<0),post=frames.filter(f=>f.dt>=0).at(-1)
 let firstSelected=null,firstNavPixel=null,firstPill=null,firstBody=null,firstCommitted=null,firstOld=null,firstOpening=null
 for(const f of frames){if(!pre||!post||f.dt<0)continue
  const moved=dist(pre.region,f.region),span=dist(pre.region,post.region),toward=dist(f.region,post.region);f.navDelta=moved
  if(span>1&&moved>1&&toward<span*.75)firstSelected??=f.dt
  if(moved>1)firstNavPixel??=f.dt
  const delta=post.pill.map((value,i)=>value-pre.pill[i])
  const sumSquares=delta.reduce((sum,x)=>sum+x*x,0)
  const projection=delta.reduce((sum,x,i)=>sum+x*(f.pill[i]-pre.pill[i]),0)/sumSquares
  const residual=Math.sqrt(delta.reduce((sum,x,i)=>sum+(f.pill[i]-pre.pill[i]-projection*x)**2,0)/sumSquares)
  f.pillProjection=projection;f.pillResidual=residual
  if(dist(pre.pill,post.pill)>2&&projection>=.28&&residual<=.28) firstPill??=f.dt

  if(colorMatches(f.next,dst)){firstBody??=f.dt;if(f.phase[1]>180&&f.phase[0]<60)firstCommitted??=f.dt;else if(f.phase[0]>180&&f.phase[1]<60)firstOpening??=f.dt}
  if(f.phase[0]>180&&f.phase[1]<60&&colorMatches(f.old,src)&&dist(f.old,pre.old)>2)firstOld??=f.dt
 }
 const onset=[firstPill,firstBody,firstOld].filter(x=>x!=null)
 const oldOnset=[firstSelected,firstBody,firstOld].filter(x=>x!=null)
 if (process.env.SAVE_FRAMES==='1' && src==='/' && dst==='/market' && row.trusted && (row.commit>50 || firstOpening===null)) {
  const key=s.k+'-'+row.epoch
  for (const [index,value] of s.frames.entries()) {
   const elapsed=value.ts-row.epoch
   if(elapsed>=-100 && elapsed<=190) await writeFile(dirname(out)+'/frame-'+key+'-'+index+'-'+Math.round(elapsed)+'.png',Buffer.from(value.data,'base64'))
  }
 }
 return {firstSelected,firstNavPixel,firstPill,firstOld,firstOpening,firstBody,firstCommitted,firstResponse:onset.length?Math.min(...onset):null,firstResponseUnadjusted:oldOnset.length?Math.min(...oldOnset):null,pre:!!pre,tabContrast:pre&&post?dist(pre.region,post.region):null,frames:frames.map(({region,...f})=>f)}

}
try{for(const [rtt,cpu] of (process.env.ONE?[[Number(process.env.ONE),Number(process.env.ONE)===0?1:4]]:[[0,1],[150,4],[400,4]])){
 const ss=[];for(const k of (process.env.BASELINE_ONLY?["before"]:["before","after"] ))ss.push(await setup(k,rtt,cpu))
 for(let i=-3;i<n;i++)for(const s of (i%2===0?ss:ss.slice().reverse())){
  const {p,cdp}=s,path=paths[(i+3)%3],src=await p.evaluate(()=>location.pathname),a=s.log.length,b=s.errors.length
  await p.bringToFront()

  let tab;if(mode==='record'){s.caps[src]=await geom(p);await p.evaluate(()=>document.querySelector('#record-phase').style.background='#f0f')
   tab=await p.locator('#main-navigation [data-locale-path="'+path+'"] .tab-icon').evaluate(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})
   const reference=await p.screenshot({type:'png',scale:'css'});const ts=await p.evaluate(()=>performance.timeOrigin+performance.now())
   s.frames=[{ts,data:reference.toString('base64'),reference:true}];s.hold=true;await cdp.send('Page.startScreencast',{format:'png',maxWidth:390,maxHeight:844,everyNthFrame:1})
   await p.waitForFunction(()=>document.visibilityState==='visible');for(let j=0;j<10&&s.frames.length<2;j++)await p.waitForTimeout(15)
  }
  const hit=await p.locator('#main-navigation [data-locale-path="'+path+'"]').boundingBox()
  if(!hit) throw Error('Target tab missing')
  const tracing=traceEnabled && src==='/' && path==='/market' && i>=0
  if(tracing) await cdp.send('Tracing.start',{categories:'devtools.timeline,blink.user_timing,cc,benchmark,input,latencyInfo,disabled-by-default-devtools.timeline.frame,disabled-by-default-devtools.screenshot',transferMode:'ReturnAsStream'})
  await p.evaluate(({path,head,rec,cadence})=>{
   const el=document.querySelector('#content'),old=[...el.querySelectorAll('h1')].find(x=>x.checkVisibility()),tab=document.querySelector('#main-navigation [data-locale-path="'+path+'"]'),before=getComputedStyle(el),op=+before.opacity,filter=before.filter
   const samples=[];let t=null,click=null,trusted=null,commit=null,firstRaf=null,selected=null,selectedDom=null,opening=null,oldChange=null,newRaf=null
   const observer=new MutationObserver(()=>{if(t!==null&&tab.hasAttribute('aria-current')&&selectedDom===null){selectedDom=performance.now()-t;performance.mark('lus-selection-dom')}})
   observer.observe(tab,{attributes:true,attributeFilter:['aria-current']})
   const arrive=()=>{if(t===null||location.pathname!==path||el.dataset.pending||!Array.from(el.querySelectorAll('h1')).some(h=>h.textContent===head&&h.checkVisibility()))return
    if(commit===null){commit=performance.now()-t;performance.mark('lus-commit');if(rec)document.querySelector('#record-phase').style.background='#0ff'}
   }
   const onDown=(e)=>{t=e.timeStamp; performance.mark('lus-pointerdown')}
   document.addEventListener('luster-route',arrive)
   tab.addEventListener('pointerdown',onDown,{capture:true,once:true})
   window.lusTapResult=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{observer.disconnect();document.removeEventListener('luster-route',arrive);reject(Error('No usable tab click'))},5000)
    tab.addEventListener('click',e=>{
     t??=e.timeStamp;click=performance.now()-t;trusted=e.isTrusted;performance.mark('lus-click')
     function tick(){
      const now=performance.now()-t;if(cadence)samples.push(now)
      firstRaf??=now
      if(tab.hasAttribute('aria-current'))selected??=now
      if(commit===null&&el.dataset.pending===path)opening??=now
      if(oldChange===null&&commit===null&&!el.dataset.pending&&old.isConnected&&old.checkVisibility()){const css=getComputedStyle(el);if(+css.opacity!==op||css.filter!==filter)oldChange=now}
      if(commit!==null&&!el.dataset.pending)newRaf??=now
      if((commit!==null&&selected!==null&&newRaf!==null&&(!cadence||now-commit>=630))||now>2500){
       clearTimeout(timeout);observer.disconnect();document.removeEventListener('luster-route',arrive);resolve({epoch:performance.timeOrigin+t,firstRaf,selected,selectedDom,opening,commit,oldChange,newRaf,click,trusted,samples});return
      }
      requestAnimationFrame(tick)
     }
     requestAnimationFrame(tick)
    },{capture:true,once:true})
   })
  },{path,head:head[path],rec:mode==='record',cadence:process.env.CADENCE==='1'})
  const start=Date.now()
  if(input==='tap') await p.touchscreen.tap(hit.x+hit.width/2,hit.y+hit.height/2)
  else await p.locator('#main-navigation [data-locale-path="'+path+'"]').evaluate(el=>el.click())
  const c=await p.evaluate(()=>window.lusTapResult)
  if(c.trusted!==(input==='tap')) throw Error('Wrong input event')
  if(tracing) {
   const complete=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve))
   await cdp.send('Tracing.end')
   const {stream}=await complete, chunks=[]
   for(;;){const chunk=await cdp.send('IO.read',{handle:stream});chunks.push(chunk.base64Encoded?Buffer.from(chunk.data,'base64'):Buffer.from(chunk.data));if(chunk.eof)break}
   await cdp.send('IO.close',{handle:stream})
   await writeFile(dirname(out)+'/trace-'+mode+'-'+input+'-'+rtt+'-'+s.k+'-'+i+'.json',Buffer.concat(chunks))
  }
  const runtime=await p.evaluate(()=>{const c=document.querySelector('#content'),css=getComputedStyle(c);return {name:css.animationName,duration:css.animationDuration,easing:css.animationTimingFunction}});const spare=1200-(Date.now()-start);if(spare>0)await p.waitForTimeout(spare)
  let pixel=null;if(mode==='record'){await cdp.send('Page.stopScreencast');s.hold=false;s.caps[path]=await geom(p);pixel=await decode(s,c,src,path,tab)}
  if(runtime.duration!==(s.k==="before"?"0.6s":"0.4s")) throw Error(s.k+JSON.stringify(runtime)); const end=await p.evaluate(()=>({url:location.pathname,active:document.querySelector('#main-navigation [aria-current]')?.getAttribute('data-locale-path'),h:document.querySelector('#content h1')?.textContent,focus:document.activeElement?.id,y:scrollY,cls:window.cls}))
  const req=s.log.slice(a);rows.push({version:bVersion,origin:s.url,sha:s.k==='before'?'013949c77ea95e5bc37c677f1f7634ca5c357c74':'0527a69a9e23f1fa3f0e46c899870e7ee52fd711',input,filterControl,key:s.k,rtt,cpu,i,path,src,mode,...c,pixel,runtime,end,correct:end.url===path&&end.active===path&&end.h===head[path],requests:req,errors:s.errors.slice(b),load:loadavg()});await writeFile(out,JSON.stringify(rows,null,1)); if(i%6===5&&s===ss[0]) console.log(mode,input,rtt,i+1,rows.length)
 }for(const s of ss)await s.c.close()
}}finally{await b.close()}
