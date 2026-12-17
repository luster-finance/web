const fs=require('fs'),{chromium,webkit,devices}=require(process.cwd()+'/node_modules/playwright')
const ev='/tmp/lus121-motion.eZfZlU',url=process.env.URL||'http://127.0.0.1:5200',all=[]
const metrics=()=>{const header=document.querySelector('.site-header').getBoundingClientRect().bottom,tabs=document.querySelector('#main-navigation').getBoundingClientRect().top
return {scroll:scrollY,height:document.documentElement.scrollHeight,view:[innerWidth,innerHeight],visible:[...document.querySelectorAll('.prizes .prize')].flatMap(a=>{
const r=a.getBoundingClientRect();if(r.bottom<=header||r.top>=tabs)return []
const name=a.querySelector('.prize-name'),range=new Range;range.selectNodeContents(name)
return [{serial:a.dataset.serial,top:r.top,h:r.height,name:name.textContent,lines:range.getClientRects().length}]})}}
;(async()=>{
for(const [engine,kind] of [['chromium',chromium],['webkit',webkit]]){
 const b=await kind.launch()
 for(const [width,locale] of [[390,'en'],[390,'ja'],[320,'ja']]) for(const path of ['/market','/'])for(const variant of ['natural','candidate']){
  const c=await b.newContext({...devices['iPhone 14'],viewport:{width,height:844}}),p=await c.newPage()
  const errors=[];p.on('pageerror',e=>errors.push(e.message))
  await p.goto(url+path+'?lang='+locale,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready)
  if(variant==='natural')await p.addStyleTag({content:'html body :is(.market,.market-catalog) .prizes > li{content-visibility:visible;contain-intrinsic-block-size:none}'})
  await p.evaluate(()=>scrollTo(0,8000));await p.waitForFunction(()=>scrollY===8000)
  const sample=async()=>{await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));return p.evaluate(metrics)}
  const before=await sample()
  const link=p.locator('#main-navigation a[data-locale-path="/profile"]')
  await link.tap();await p.waitForURL('**/profile?lang='+locale);await p.waitForFunction(()=>!document.documentElement.dataset.routeMotion)
  await p.goBack();await p.waitForURL(url+path+'?lang='+locale);await p.waitForFunction(()=>!document.documentElement.dataset.routeMotion && scrollY>7000)
  const back=await sample()
  let wrappedCard
  if(width===320&&path==='/market'){
    await p.screenshot({path:ev+'/rc4-'+engine+'-'+variant+'-320-market.png'})
    const wrapped=await p.evaluate(()=>{const names=[...document.querySelectorAll('.prize-name')];return names.sort((a,b)=>b.textContent.length-a.textContent.length)[0]?.closest('.prize')?.dataset.serial})
    if(wrapped) {await p.locator('.prize[data-serial="'+wrapped+'"]').scrollIntoViewIfNeeded();wrappedCard=await sample();await p.screenshot({path:ev+'/rc4-'+engine+'-'+variant+'-wrapped.png'})}
  }
  all.push({engine,version:b.version(),width,locale,path,variant,before,back,wrappedCard,errors})
  fs.writeFileSync(ev+'/rc4-history-geometry.json',JSON.stringify(all,null,2))
  await c.close()
 }
 await b.close()
}
})().catch(e=>{console.error(e);process.exit(1)})
