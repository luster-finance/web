import { chromium, webkit } from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/playwright/index.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
const [name,base,output,marker]=process.argv.slice(2);
for(const [engine,type] of Object.entries({chromium,webkit})){
 const b=await type.launch();
 try{for(const [size,width,height] of [['pc',1440,900],['sp',390,844]]){
 const folder=output+'/'+engine+'-'+size;await mkdir(folder,{recursive:true});
 const c=await b.newContext({locale:'en-US',viewport:{width,height},deviceScaleFactor:1,isMobile:size==='sp',hasTouch:size==='sp',recordVideo:{dir:folder,size:{width,height}}});
 const p=await c.newPage(),errors=[],requests=[],rows=[];
 if(name==='baseline')await c.route(u=>u.origin===base,r=>r.continue({headers:{...r.request().headers(),'Cloudflare-Workers-Version-Overrides':'luster-testnet="e5553b18-a4bb-4f37-83b9-a42dbb159fda"'}}));
 p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});p.on('pageerror',e=>errors.push(e.message));
 p.on('request',r=>requests.push([r.resourceType(),r.url()]));
 await p.goto(base+'/?lang=en',{waitUntil:'networkidle'});if(!(await p.content()).includes(marker))throw Error('build marker mismatch');
 await p.waitForTimeout(1500);
 await p.evaluate(()=>{window.probes=[];document.addEventListener('animationstart',e=>{if(e.target.id!=='content')return;const a=e.target.getAnimations().find(a=>a.animationName===e.animationName);if(a)window.probes.push({name:e.animationName,at:performance.now(),duration:a.effect.getTiming().duration,easing:getComputedStyle(e.target).animationTimingFunction,first:a.effect.getKeyframes()[0]});},true)});
 for(const [path,heading] of [['/market','Market'],['/profile','Profile'],['/','Luster Coin Pack']]){
 const link=p.locator('#main-navigation [data-locale-path="'+path+'"]');const i=requests.length;
 if(size==='sp')await link.tap();else await link.click();
 await p.waitForFunction(h=>document.querySelector('#content:not([data-pending]) h1')?.textContent===h,heading);
 await p.waitForTimeout(800);const state=await p.evaluate(()=>({url:location.href,head:document.querySelector('#content h1')?.textContent,selected:document.querySelector('#main-navigation [aria-current]')?.dataset.localePath,focus:document.activeElement?.id,y:scrollY,animation:window.probes.at(-1),count:window.probes.length}));if(new URL(state.url).origin!==base||state.selected!==path||state.count!==rows.length+1)throw Error(JSON.stringify(state));rows.push({...state,requests:requests.slice(i)});await p.screenshot({path:folder+'/'+(path.slice(1)||'gacha')+'.png'});
 }await c.close();const video=await p.video().path();await writeFile(folder+'/run.json',JSON.stringify({engine,version:b.version(),size,rows,errors,video},null,2));console.log(engine,size,errors.length);
 }}finally{await b.close()}
}
