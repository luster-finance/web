const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const pw=require(process.cwd()+'/node_modules/playwright');
const engine=process.env.ENGINE||'chromium', width=Number(process.env.WIDTH||390);
const sites=JSON.parse(process.env.SITES), modes=Object.keys(sites), all=[], out=process.env.OUT;
const stamp=()=>new Date().toISOString();
function init(){
  window.shifts=[];if(PerformanceObserver.supportedEntryTypes.includes('layout-shift'))
    new PerformanceObserver(list=>list.getEntries().filter(e=>!e.hadRecentInput).forEach(e=>window.shifts.push([e.startTime,e.value]))).observe({type:'layout-shift',buffered:true});
  window.track=null;
  const native=document.startViewTransition?.bind(document);
  if(native) document.startViewTransition=fn=>{
    const m=window.track;if(!m)return native(fn);
    const at=k=>m[k]??=performance.now()-m.t0;
    at('start');const vt=native(()=>{at('updateBegin');const result=fn();at('updateReturned');return result});
    vt.updateCallbackDone.then(()=>at('updated'),()=>at('skipped'));vt.ready.then(()=>at('ready'),()=>at('skipped'));vt.finished.then(()=>at('finished'));return vt;
  };
  document.addEventListener('luster-route',()=>{const m=window.track;if(m&&location.pathname===m.target)m.commit??=performance.now()-m.t0});
}
async function gesture({target,mode,recordFrames}){
  let c=document.getElementById('content');
  const a=document.querySelector('#main-navigation a[data-locale-path="'+target+'"]');
  const existing=new Set(document.getAnimations()), prev=c.innerHTML;
  const m={target}, frames=[];window.track=m;
  m.t0=performance.now();a.click();
  return await new Promise(resolve=>{
    const tick=()=>{
      const t=performance.now()-m.t0;
      c=document.getElementById('content');
      const effects=document.getAnimations();
      const vt=effects.filter(x=>x.effect?.pseudoElement?.includes('view-transition'));
      const css=effects.filter(x=>!existing.has(x)&&x.effect?.target===c&&/^route-enter-[ab]$/.test(x.animationName));
      const native=mode==='v2'||mode==='original';
      if((native?vt:css).length)m.pm??=t;
      const style=getComputedStyle(c);
      const active=m.ready!=null&&m.finished==null;
      const oldName=mode==='v2'?'menu-outgoing':'route-content', newName=mode==='v2'?'menu-incoming':'route-content';
      const old=active?getComputedStyle(document.documentElement,'::view-transition-old('+oldName+')'):null;
      const next=active?getComputedStyle(document.documentElement,'::view-transition-new('+newName+')'):null;
      const opacity=Number(style.opacity), oldOpacity=old&&Number(old.opacity),newOpacity=next&&Number(next.opacity);
      const moving=native?active&&old&&(oldOpacity<1||(old.filter!=='none'&&old.filter!=='blur(0px)')||old.transform!=='none'&&old.transform!=='matrix(1, 0, 0, 1, 0, 0)'):css.length>0&&(opacity<1||style.transform!=='none'||style.filter!=='none');
      if(moving)m.firstMovement??=t;
      // Fractional opacity relative to the starting phase of this effect is a separate frame diagnostic.
      if(native?moving:css.length&&opacity>(mode==='css'?0.2:0.4)&&opacity<1)m.firstProgress??=t;
      const shell=c.dataset.pending===target;
      const real=!c.dataset.pending&&location.pathname===target&&c.querySelector(target==='/'?'.market h1':target==='/market'?'.market-catalog h1':'.profile h1');
      if(shell)m.shellDOM??=t;
      if(real)m.realDOM??=t;
      const pmCommitted=location.pathname===target && c.innerHTML!==prev && (c.querySelector('h1,h2')?.textContent||'').trim().length>0;
      if(pmCommitted)m.legacyPM??=t;
      const visible=native?(m.finished!=null||active&&newOpacity>0&&opacity>0):opacity>0;
      if(visible&&shell)m.shellVisible??=t;
      if(visible&&real)m.realVisible??=t;
      if(m.pm!=null&&(native?m.finished!=null:css.length===0))m.endFrame??=t;
      if(recordFrames)frames.push({t,oldOpacity,newOpacity,opacity,oldFilter:old?.filter,newFilter:next?.filter,transform:style.transform,shell,real:!!real,effects:vt.map(x=>x.effect.pseudoElement)});
      if(m.realVisible!=null&&m.endFrame!=null||t>1800){
        m.shifts=window.shifts.filter(([time])=>time>=m.t0);
        m.supportsCLS=PerformanceObserver.supportedEntryTypes.includes('layout-shift');
        if(recordFrames)m.frames=frames;
        window.track=null;return resolve(m)
      }
      requestAnimationFrame(tick)
    };requestAnimationFrame(tick)
  })
}
(async()=>{const b=await pw[engine].launch();for(const rtt of (process.env.RTTS||'0,150,400').split(',').map(Number)){
 const sessions=[];
 for(const [mode,url] of Object.entries(sites)){
 const ctx=await b.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,isMobile:width===390});
 const p=await ctx.newPage(),requests={document:0,rsc:0,privy:0},errors=[],warmed=new Set();
 p.on('request',r=>{if(r.resourceType()==='document')requests.document++;if(new URL(r.url()).searchParams.has('_rsc'))requests.rsc++;if(/privy/i.test(r.url()))requests.privy++});
 p.on('requestfinished',r=>{if(new URL(r.url()).searchParams.has('_rsc'))warmed.add(new URL(r.url()).pathname)});
 p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await p.addInitScript(init);await p.goto(url+'/',{waitUntil:'networkidle'});await p.waitForFunction(()=>document.querySelector('.account .sign-in')&&!document.querySelector('.account .sign-in').disabled);
 if(process.env.PROBE_STYLE)await p.addStyleTag({content:process.env.PROBE_STYLE});
 const limit=Date.now()+15000;while(warmed.size<2&&Date.now()<limit)await p.waitForTimeout(50);
 const cdp=engine==='chromium'?await ctx.newCDPSession(p):null;
 if(rtt){await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:rtt,downloadThroughput:1.5e6/8*10,uploadThroughput:750e3/8*10});await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})}
 sessions.push({mode,p,ctx,requests,errors,warmed,cdp,url})
 }
 for(let i=-3;i<(Number(process.env.N)||30);i++){
 for(const s of (i%2?[...sessions].reverse():sessions)){
 const before={...s.requests},nerr=s.errors.length;
 const target=['/market','/profile','/'][(i+3)%3];
 const gap=1200-(Date.now()-(s.last||0));if(gap>0)await s.p.waitForTimeout(gap);
 const from=Date.now();s.last=from;
 const m=await s.p.evaluate(gesture,{target,mode:s.mode,recordFrames:i===0||i===1});
 all.push({...m,i,rtt,cpu:rtt?4:1,engine,version:b.version(),width,mode:s.mode,url:s.url,utc:stamp(),hostLoad:os.loadavg(),warmed:[...s.warmed],requests:Object.fromEntries(Object.entries(before).map(([k,v])=>[k,s.requests[k]-v])),errors:s.errors.slice(nerr)});
 fs.writeFileSync(out,JSON.stringify(all));}
 }for(const s of sessions)await s.ctx.close()
}await b.close()})().catch(e=>{console.error(e);process.exit(1)})
