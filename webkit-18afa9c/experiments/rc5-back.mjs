import {chromium,webkit} from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs'
import {writeFile} from 'node:fs/promises'
const rows=[],output=process.argv[2]
for(const [engine,type] of Object.entries({chromium,webkit})){
 const b=await type.launch()
 for(const split of [false,true]) for(const cut of ['readyBack','paintBack','paintTab']){
 const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const p=await ctx.newPage()
 try{
 await p.addInitScript(([split,cut])=>{window.__trialSplit=split;window.samples=[];const vt=document.startViewTransition.bind(document);document.startViewTransition=(fn)=>{const t=vt(fn);t.ready.then(()=>{if(window.backOnReady){
   const act=()=>{
     window.backOnReady=false;
     window.samples.push({event:'cut',path:location.pathname,head:document.querySelector('#content h1')?.textContent,length:history.length,selected:document.querySelector('#main-navigation [aria-current]')?.getAttribute('data-locale-path'),sincePublish:performance.getEntriesByName('trial.publish').at(-1)?.startTime??null,time:performance.now(),oldOpacity:getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)').opacity});
     if(cut==='paintTab')document.querySelector('#main-navigation a[data-locale-path="/"]').click();else history.back()
   };
   if(cut==='readyBack')act();
   else {const until=performance.now()+800;const firstChanged=()=>{const old=document.getAnimations().some(a=>a.effect?.pseudoElement==='::view-transition-old(menu-outgoing)');if(old&&Number(getComputedStyle(document.documentElement,'::view-transition-old(menu-outgoing)').opacity)<1)act();else if(performance.now()<until)requestAnimationFrame(firstChanged)};requestAnimationFrame(firstChanged)}
  }},()=>{});return t};addEventListener('popstate',()=>window.samples.push({event:'popstate',path:location.pathname}));document.addEventListener('luster-route',()=>window.samples.push({event:'commit',path:location.pathname}));},[split,cut]);
 await p.goto('http://127.0.0.1:5210/?lang=en',{waitUntil:'networkidle'});await p.locator('.sign-in').first().waitFor();
 await p.locator('#main-navigation a[data-locale-path="/profile"]').tap();
 await p.waitForFunction(()=>location.pathname==='/profile'&&!document.documentElement.dataset.routeMotion);
 await p.evaluate(()=>{window.samples=[];performance.clearMarks("trial.publish");window.backOnReady=true});
 await p.locator('#main-navigation a[data-locale-path="/market"]').tap();
 await p.waitForFunction(()=>window.samples.some(s=>s.event==='cut')&&!document.documentElement.dataset.routeMotion);await p.waitForFunction(()=>document.activeElement?.id==='content');
 await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 rows.push({engine,split,cut,...await p.evaluate(()=>({path:location.pathname,focus:document.activeElement?.id,head:document.querySelector('#content h1')?.textContent,selected:document.querySelector('#main-navigation [aria-current]')?.getAttribute('data-locale-path'),history:history.length,events:window.samples}))});
 }catch(e){rows.push({engine,split,cut,error:String(e)})}finally{await ctx.close();await writeFile(output,JSON.stringify(rows,null,2))}
 }await b.close()
}
