import {chromium,webkit} from '/Users/asumayamada/orca/workspaces/web/lus-128-menu-blur/node_modules/playwright/index.mjs';
import {writeFile} from 'node:fs/promises';
const [base,out]=process.argv.slice(2),rows=[];
for(const [engine,type] of Object.entries({chromium,webkit})){
 const browser=await type.launch();
 try{for(const [size,width,height] of [['pc',1440,900],['sp',390,844]]){
  const page=await browser.newPage({viewport:{width,height},isMobile:size==='sp',hasTouch:size==='sp',locale:'en-US'});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await page.goto(base+'/?lang=en',{waitUntil:'networkidle'});await page.waitForTimeout(900);
  const snap=()=>page.evaluate(()=>{
   const rect=selector=>{const r=document.querySelector(selector)?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height]};
   return {doc:window.documentToken,href:location.href,head:document.querySelector('#content h1')?.textContent,y:scrollY,focus:document.activeElement?.id,bar:rect('#draw-bar'),header:rect('.site-header .bar'),nav:rect('#main-navigation')};
  });
  await page.evaluate(()=>{window.documentToken=Math.random();scrollTo(0,900)});await page.waitForTimeout(300);
  const before=await snap();const a=page.locator('#main-navigation a[data-locale-path="/market"]');if(size==='sp')await a.tap();else await a.click();await page.waitForURL('**/market?lang=en');await page.waitForTimeout(700);
  const market=await snap();await page.goBack();await page.waitForFunction(()=>location.pathname==='/'&&document.querySelector('#content h1')?.textContent==='Luster Coin Pack');await page.waitForTimeout(700);
  const back=await snap();await page.goForward();await page.waitForFunction(()=>location.pathname==='/market'&&document.querySelector('#content h1')?.textContent==='Market');await page.waitForTimeout(700);
  const forward=await snap();rows.push({engine,size,before,market,back,forward,errors,ok:before.y>=900&&before.y===back.y&&[market,back,forward].every(s=>s.doc===before.doc&&new URL(s.href).origin===base&&s.focus==='content')&&JSON.stringify(before.nav)===JSON.stringify(back.nav)&&JSON.stringify(before.bar)===JSON.stringify(back.bar)&&errors.length===0});await page.close();await writeFile(out,JSON.stringify(rows,null,2));
 }}finally{await browser.close()}
}
if(rows.some(r=>!r.ok))process.exitCode=1;
