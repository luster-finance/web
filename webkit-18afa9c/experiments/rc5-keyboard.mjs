import { chromium, webkit } from '/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright/index.mjs';
import {writeFile} from 'node:fs/promises';
const [out,...ports]=process.argv.slice(2), rows=[]
for(const port of ports) for (const [name,type] of Object.entries({chromium,webkit})) {
 const browser=await type.launch();
 try {for(const width of [390,1440]){
 const ctx=await browser.newContext({viewport:{width,height:width===390?844:1000},isMobile:width===390,hasTouch:width===390});
 try{
 const page=await ctx.newPage();const errors=[], requests=[], states=[],warm=new Set();
 page.on('pageerror',e=>errors.push(e.message));page.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
 page.on('requestfinished',r=>{let u=new URL(r.url());if(u.searchParams.has('_rsc'))warm.add(u.pathname)});
 await page.addInitScript(()=>{window.__trialSplit=true});
 await page.goto('http://127.0.0.1:'+port+'/?lang=en',{waitUntil:'networkidle'});
 await page.locator('.account .sign-in').waitFor();
 for(let n=0;n<100&&!['/market','/profile'].every(x=>warm.has(x));n++)await page.waitForTimeout(100);
 if(!['/market','/profile'].every(x=>warm.has(x)))throw Error('missing warm payloads '+[...warm]);
 page.on('request',r=>{const u=new URL(r.url());if(r.resourceType()==='document'||u.searchParams.has('_rsc')||/privy/i.test(u.hostname))requests.push(u.pathname)});
 const startLength=await page.evaluate(()=>history.length);
 for(const [path,heading,action] of [['/market','Market','enter'],['/','Luster Coin Pack','back'],['/market','Market','forward']]){
 if(action==='enter'){await page.locator('#main-navigation a[data-locale-path="/market"]').focus();await page.keyboard.press('Enter')}
 else await page.evaluate(action=>history[action](),action);
 await page.waitForFunction(([p,h])=>location.pathname===p&&document.querySelector('#content h1')?.textContent.trim()===h&&!document.documentElement.hasAttribute('data-route-motion'),[path,heading],{timeout:6000});
 const state=await page.evaluate(()=>({focus:document.activeElement?.id,history:history.length,selected:document.querySelector('#main-navigation [aria-current]')?.getAttribute('data-locale-path'),scroll:scrollY,origin:location.origin}));
 states.push({action,path,...state})
 }
 rows.push({port,name,width,startLength,states,errors,requests,pass:states.every(s=>s.focus==='content'&&s.history===startLength+1&&s.selected===s.path&&s.scroll===0)&&!errors.length&&!requests.length});
 } catch(e){rows.push({port,name,width,error:String(e)})}finally{await ctx.close();await writeFile(out,JSON.stringify(rows,null,2))}
 }}finally{await browser.close()}
}
