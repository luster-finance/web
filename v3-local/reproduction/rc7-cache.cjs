const {chromium}=require('/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright')
const {PNG}=require('/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright-core/lib/utilsBundle.js')
const {writeFileSync}=require('node:fs')
const {loadavg}=require('node:os')
const mode=process.argv[2],n=Number(process.env.N??30),root='https://11f80e54-luster-web-pr-preview.yamadaasuma.workers.dev'
const launch=async()=>{
 const browser=await chromium.launch(),rows=[]
 for(const [rtt,cpu] of [[150,4]]){
  const sessions=[]
  for(const [key,origin] of [['v2',root],['v3','http://127.0.0.1:5213']]){
   const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true}),p=await ctx.newPage(),cdp=await ctx.newCDPSession(p)
   const wire=[];const network=new Map();const req=[],errors=[],s={wire,key,ctx,p,cdp,origin,req,errors,frames:[],keep:false};sessions.push(s)
   await p.addInitScript(()=>{window.totalShift=0;new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.totalShift+=e.value}).observe({type:'layout-shift',buffered:true})})
   p.on('pageerror',e=>errors.push(e.message));p.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});p.on('request',r=>req.push([r.resourceType(),r.url()]))
   cdp.on('Network.requestWillBeSent',e=>{if(e.type!=='Image')return;const stack=e.initiator?.stack?.callFrames?.slice(0,4).map(f=>[f.functionName,f.url,f.lineNumber]);const rec={url:e.request.url,id:e.requestId,ts:e.timestamp,cacheEvent:false,initiator:e.initiator.type,stack};network.set(e.requestId,rec);wire.push(rec)})
   cdp.on('Network.requestServedFromCache',e=>{const rec=network.get(e.requestId);if(rec)rec.cacheEvent=true})
   cdp.on('Network.responseReceivedExtraInfo',e=>{const rec=network.get(e.requestId);if(rec)rec.wireStatus=e.statusCode})
   cdp.on('Network.responseReceived',e=>{const rec=network.get(e.requestId);if(rec)Object.assign(rec,{status:e.response.status,disk:e.response.fromDiskCache,service:e.response.fromServiceWorker,prefetch:e.response.fromPrefetchCache,headers:{cache:e.response.headers['cache-control']||e.response.headers['Cache-Control']}})})
   cdp.on('Network.loadingFinished',e=>{const rec=network.get(e.requestId);if(rec)rec.encodedBytes=e.encodedDataLength})
   await p.goto(origin+'/?lang=en',{waitUntil:'networkidle'});await p.waitForTimeout(1500)
   await cdp.send('Network.enable');if(rtt)await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:rtt,downloadThroughput:1875000,uploadThroughput:937500})
   if(cpu>1)await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu})
   if(mode==='pixels'){
    cdp.on('Page.screencastFrame',f=>{cdp.send('Page.screencastFrameAck',{sessionId:f.sessionId}).catch(()=>{});if(s.keep)s.frames.push([f.metadata.timestamp*1000,f.data])})
   }
  }
  for(let i=-3;i<n;i++){const path=['/market','/profile','/'][(i+3)%3]
   for(const s of (i%2===0?sessions:sessions.slice().reverse())){
    const {p,key,cdp,origin}=s
    if(mode==='pixels'){
     s.probe=await p.evaluate(()=>{const body=[...document.querySelectorAll('#content h1')].find(n=>n.checkVisibility());document.querySelector('[data-probe-old]')?.remove();const marker=document.createElement('span');marker.setAttribute('data-probe-old','');if(getComputedStyle(body).position==='static')body.style.position='relative';Object.assign(marker.style,{position:'absolute',display:'block',left:'2px',top:'4px',width:'20px',height:'16px',padding:'0',backgroundColor:'black',zIndex:'20',pointerEvents:'none'});body.append(marker);const r=marker.getBoundingClientRect();document.addEventListener('luster-route',()=>marker.remove(),{once:true});return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})
     s.frames=[];s.keep=true;await cdp.send('Page.startScreencast',{format:'png',maxWidth:195,maxHeight:422,everyNthFrame:1})
     await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
     const reference=await cdp.send('Page.captureScreenshot',{format:'png',clip:{x:s.probe.x-2,y:s.probe.y-2,width:4,height:4,scale:1}})
     const ref=PNG.sync.read(Buffer.from(reference.data,'base64'));s.black=ref.data[0]===0&&ref.data[1]===0&&ref.data[2]===0;if(!s.black)throw Error("Unreadable old pixel "+key+" "+path+" "+JSON.stringify(s.probe)+" "+[...ref.data.slice(0,4)])
    }
    const a=s.req.length,b=s.errors.length,w=s.wire.length;const active=Date.now(),cls=await p.evaluate(()=>window.totalShift)
    const counters=await p.evaluate(({key,path,mode})=>new Promise(resolve=>{
     const link=document.querySelector('#main-navigation a[data-locale-path="'+path+'"]')
     const before=performance.now(),epoch=performance.timeOrigin+before;link.click();const syncClick=performance.now()-before
     if(mode==='pixels'){resolve({epoch,syncClick});return}
     let detected=null
     const frame=()=>{
      const now=performance.now()-before,ghost=document.querySelector('[data-menu-ghost]')
      const animation=key==='v3'?ghost?.getAnimations()[0]:document.getAnimations().find(a=>a.effect?.pseudoElement==='::view-transition-old(menu-outgoing)')
      if(animation){
       detected??=now;const css=key==='v3'?getComputedStyle(ghost):getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)')
       const opacity=Number(css.opacity),blur=Number(/blur\(([.\d]+)/.exec(css.filter)?.[1]??0)
       if(opacity<1||blur>0){resolve({epoch,syncClick,detected,actual:now,opacity,blur});return}
      }
      if(now>2500){resolve({epoch,syncClick,detected,actual:null});return}
      requestAnimationFrame(frame)
     };requestAnimationFrame(frame)
    }),{key,path,mode})
    const delay=1200-(Date.now()-active);if(delay>0)await p.waitForTimeout(delay)
    if(mode==='pixels'){
     await cdp.send('Page.stopScreencast');s.keep=false
     counters.pixelFrames=s.frames.map(([timestamp,data])=>{const {width,height,data:bytes}=PNG.sync.read(Buffer.from(data,'base64'));if(width<100||Math.abs(height/width-844/390)>.05)return null;let sum=[0,0,0];const x=Math.floor(width*s.probe.x/390),y=Math.floor(height*s.probe.y/844);for(let yy=y-1;yy<=y+1;yy++)for(let xx=x-1;xx<=x+1;xx++)for(let c=0;c<3;c++)sum[c]+=bytes[(yy*width+xx)*4+c];return [Math.round((timestamp-counters.epoch)*1000)/1000,...sum.map(k=>Math.round(k/9*100)/100)]}).filter(Boolean);counters.probe=s.probe
     const pre=counters.pixelFrames.filter(f=>f[0]<=0&&Math.max(...f.slice(1))===0).at(-1)
     const changed=(pre||s.black)&&counters.pixelFrames.find(f=>f[0]>=0&&f.slice(1).some(c=>c>=1))
     counters.actualPixel=changed?.[0]??null;counters.preBlack=!!pre;counters.referenceBlack=s.black
    }
    const end=await p.evaluate(()=>({path:location.pathname,h:document.querySelector('#content h1')?.textContent,focus:document.activeElement?.id,selected:document.querySelector('#main-navigation [aria-current]')?.getAttribute('data-locale-path'),cls:window.totalShift}))
    const requests=s.req.slice(a)
    rows.push({wire:s.wire.slice(w),resources:await p.evaluate(({t})=>performance.getEntriesByType('resource').filter(e=>e.startTime+performance.timeOrigin>=t&&e.initiatorType==='img').map(e=>({url:e.name,size:e.transferSize,encoded:e.encodedBodySize,delivery:e.deliveryType})),{t:counters.epoch}),key,origin,i,path,rtt,cpu,engine:browser.version(),load:loadavg(),mode,...counters,reached:path===end.path&&end.selected===path&&({'/':'Luster Coin Pack','/market':'Market','/profile':'Profile'}[path]===end.h),end,deltaCLS:end.cls-cls,doc:requests.filter(([t])=>t==='document').length,rsc:requests.filter(([,u])=>new URL(u).searchParams.has('_rsc')).length,privy:requests.filter(([,u])=>/privy/i.test(new URL(u).hostname)).length,images:requests.filter(([t])=>t==='image').map(([,u])=>new URL(u).pathname),errors:s.errors.slice(b)})
    writeFileSync(process.argv[3],JSON.stringify(rows,null,2))
   }
  }
  for(const s of sessions)await s.ctx.close()
 }
 await browser.close()
};launch().catch(e=>{console.error(e);process.exit(1)})
