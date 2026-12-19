import { chromium, webkit } from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/playwright/index.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
const [name,base,output,marker]=process.argv.slice(2);
for(const [engine,type] of Object.entries({chromium,webkit})){
 const b=await type.launch();
 try{for(const [size,width,height] of [['pc',1440,900],['sp',390,844]]){
 const folder=output+'/'+engine+'-'+size;await mkdir(folder,{recursive:true});
 const c=await b.newContext({locale:'en-US',viewport:{width,height},deviceScaleFactor:1,isMobile:size==='sp',hasTouch:size==='sp',recordVideo:{dir:folder,size:{width,height}}});
 const p=await c.newPage(),errors=[],requests=[],rows=[];
 await p.addInitScript(()=>{document.addEventListener('pointerdown',e=>{if(!e.target.closest('#main-navigation'))return;let m=document.getElementById('video-sync');if(!m){m=document.createElement('i');m.id='video-sync';Object.assign(m.style,{position:'fixed',left:'0',top:'0',width:'8px',height:'8px',zIndex:'2147483647',pointerEvents:'none'});document.body.append(m)}const path=e.target.closest('a')?.getAttribute('data-locale-path');m.style.background=path==='/market'?'#f00':path==='/profile'?'#0f0':'#00f';},true)});

 if(name==='baseline')await c.route(u=>u.origin===base,r=>r.continue({headers:{...r.request().headers(),'Cloudflare-Workers-Version-Overrides':'luster-testnet="8f66bde9-c9f6-403c-bd25-b0445f78fba4"'}}));
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});p.on('pageerror',e=>errors.push(e.message));
 p.on('request',r=>requests.push([r.resourceType(),r.url()]));
 await p.goto(base+'/?lang=en',{waitUntil:'networkidle'});if(!(await p.content()).includes(marker))throw Error('build marker mismatch');
 await p.waitForTimeout(1500);
 await p.evaluate(()=>{window.probes=[];document.addEventListener('animationstart',e=>{if(e.target.id!=='content')return;const a=e.target.getAnimations().find(a=>a.animationName===e.animationName);if(a)window.probes.push({name:e.animationName,at:performance.now(),duration:a.effect.getTiming().duration,easing:getComputedStyle(e.target).animationTimingFunction,first:a.effect.getKeyframes()[0]});},true)});
 for(const [path,heading] of [['/market','Market'],['/profile','Profile'],['/','Luster Coin Pack']]){
 const link=p.locator('#main-navigation [data-locale-path="'+path+'"]');const i=requests.length;
 await p.waitForTimeout(400);
 if(size==='sp')await link.tap();else await link.click();
 await p.waitForFunction(h=>document.querySelector('#content:not([data-pending]) h1')?.textContent===h,heading);
 await p.waitForTimeout(800);const state=await p.evaluate(()=>({url:location.href,head:document.querySelector('#content h1')?.textContent,selected:document.querySelector('#main-navigation [aria-current]')?.dataset.localePath,focus:document.activeElement?.id,y:scrollY,animation:window.probes.at(-1),count:window.probes.length}));if(new URL(state.url).origin!==base||state.selected!==path||state.count!==rows.length+1)throw Error(JSON.stringify(state));rows.push({...state,requests:requests.slice(i)});await p.screenshot({path:folder+'/'+(path.slice(1)||'gacha')+'.png'});
 }
 // Pose the real animation at the same elapsed time for a timing-independent visual comparison.
 await p.evaluate(()=>{const content=document.querySelector('#content');content.addEventListener('animationstart',e=>{if(!e.animationName.startsWith('route-enter-menu'))return;const a=content.getAnimations().find(a=>a.animationName===e.animationName);a.pause();a.currentTime=100;},{once:true})});
 const nav=p.locator('#main-navigation [data-locale-path="/market"]');if(size==='sp')await nav.tap();else await nav.click();
 await p.waitForFunction(()=>{const content=document.querySelector('#content');return !content.dataset.pending&&content.querySelector('h1')?.textContent==='Market'&&content.getAnimations().some(a=>a.playState==='paused')});
 await p.screenshot({path:folder+'/100ms.png'});await c.close();const video=await p.video().path();await writeFile(folder+'/run.json',JSON.stringify({engine,version:b.version(),size,rows,errors,video},null,2));console.log(engine,size,errors.length);
 }}finally{await b.close()}
}
