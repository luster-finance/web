const {chromium,webkit,devices}=require('/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright')
const {writeFileSync}=require('node:fs')
const origin='http://127.0.0.1:5204',records=[]
async function sample(p){return p.evaluate(async()=>{
 await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
 const rect=b=>{let r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}
 const header=document.querySelector('.site-header').getBoundingClientRect().bottom,bar=document.querySelector('#draw-bar'),nav=document.querySelector('#main-navigation')
 const end=innerWidth<640?Math.min(nav.getBoundingClientRect().top,bar&&!bar.hidden?bar.getBoundingClientRect().top:innerHeight):innerHeight
 const cards=[...document.querySelectorAll('.market .prizes > li:not([hidden]) .prize')].map(c=>({id:c.dataset.serial,rect:rect(c),img:rect(c.querySelector('.prize-img')),row:rect(c.closest('li'))}))
 return {hash:location.pathname,focus:document.activeElement?.id,scroll:scrollY,height:document.documentElement.scrollHeight,bar:bar&&!bar.hidden?rect(bar):null,nav:rect(nav),first:cards.find(c=>c.rect[1]+c.rect[3]>header&&c.rect[1]<end)?.id,cards}
})}
;(async()=>{for(const [engine,type] of Object.entries({chromium,webkit})){const b=await type.launch()
 for(const [width,locale] of [[390,'en'],[390,'ja'],[320,'ja'],[1440,'en'],[1440,'ja']])for(const candidate of [false,true]){
 const ctx=await b.newContext(width<640?{...devices['iPhone 14'],viewport:{width,height:844}}:{viewport:{width,height:1000}}),p=await ctx.newPage();const row={engine,version:b.version(),width,locale,candidate,errors:[]};
 p.on('pageerror',e=>row.errors.push(e.message));p.on('console',m=>{if(m.type()==='error')row.errors.push(m.text())})
 try{
 await p.goto(origin+'/?lang='+locale,{waitUntil:'networkidle'});await p.locator('.sign-in').first().waitFor()
 if(candidate)await p.addStyleTag({content:'.market .prize-img { content-visibility:auto }'})
 row.top=await sample(p);await p.evaluate(()=>scrollTo(0,8000));row.deep=await sample(p);
 await p.locator('#main-navigation a[data-locale-path="/profile"]').click();await p.waitForURL('**/profile?lang='+locale);await p.waitForFunction(()=>!document.documentElement.dataset.routeMotion)
 await p.goBack();await p.waitForURL(origin+'/?lang='+locale);await p.waitForFunction(()=>document.querySelector('.market .prizes')&&!document.documentElement.dataset.routeMotion)
 row.back=await sample(p)
 const card=p.locator('.market .prize[data-serial="'+row.back.first+'"]');row.href=await card.getAttribute('href');await card.focus();row.cardFocused=await card.evaluate(el=>document.activeElement===el);await p.keyboard.press('Enter')
 await p.waitForURL(new URL(row.href,origin).href);await p.waitForFunction(()=>!document.documentElement.dataset.routeMotion&&!!document.querySelector('#coin-page'))
 row.coin=await p.evaluate(()=>({path:location.pathname,focus:document.activeElement?.id}));await p.goBack();await p.waitForURL(origin+'/?lang='+locale);await p.waitForFunction(()=>!document.documentElement.dataset.routeMotion&&!!document.querySelector('.market .prizes'));row.return=await sample(p)
 }catch(e){row.error=String(e)}finally{records.push(row);writeFileSync('rc8-geometry.json',JSON.stringify(records,null,2));await ctx.close()}
 }await b.close()}})().catch(e=>{console.error(e);process.exit(1)})
