const {chromium,webkit,devices}=require(process.cwd()+'/node_modules/playwright'),fs=require('fs');
(async()=>{const rows=[];for(const [engine,browser] of Object.entries({chromium,webkit})){
 const b=await browser.launch()
 for(const mobile of [false,true])for(const action of ['press','back']){
 const p=await b.newPage(mobile?{...devices['iPhone 14'],viewport:{width:390,height:844}}:{viewport:{width:1440,height:1000}});const errors=[];p.on('pageerror',e=>errors.push(e.message))
 await p.goto('http://127.0.0.1:5205/market?lang=en',{waitUntil:'networkidle'});await p.locator('.account .sign-in').waitFor()
 const sample=await p.evaluate(async action=>{
 const start=document.startViewTransition.bind(document),tab=path=>document.querySelector('#main-navigation a[data-locale-path="'+path+'"]')
 const events=[];let n=0,cutAt=0,actual;
 document.addEventListener('animationstart',e=>{if(e.target.id==='content')events.push(e.animationName)})
 document.startViewTransition=fn=>{n++;const v=start(fn);if(n===1){v.ready.then(()=>{const a=document.querySelector('#content').getAnimations().find(a=>a.animationName==='menu-enter');a.pause();a.currentTime=500});v.finished.then(()=>{cutAt=performance.now();const e=document.getElementById('content');actual=[getComputedStyle(e).opacity,getComputedStyle(e).filter,e.getAnimations().map(a=>a.playState)];if(action==='back')history.back();else tab('/').click()})}return v}
 tab('/profile').click()
 const dest=action==='back'?'/market':'/';await new Promise((resolve,reject)=>{const deadline=setTimeout(()=>reject(Error('route or animation did not settle: '+location.href)),10000);const tick=()=>{if(cutAt&&location.pathname===dest&&!document.documentElement.hasAttribute('data-menu-incoming')&&!document.getElementById('content').getAnimations().length){clearTimeout(deadline);resolve()}else requestAnimationFrame(tick)};requestAnimationFrame(tick)})
 const e=document.getElementById('content');return {atCut:actual,nativeCount:n,subsequentFrames:events,arrived:location.pathname,current:document.querySelector('#main-navigation [aria-current]').dataset.localePath,active:e.getAnimations().length,opacity:getComputedStyle(e).opacity,filter:getComputedStyle(e).filter}
 },action)
 rows.push({engine,mobile,action,sample,errors});fs.writeFileSync('/tmp/lus121-motion.eZfZlU/rc4-late-cut.json',JSON.stringify(rows,null,2));await p.close()
 }
 await b.close()
}})().catch(e=>{console.error(e);process.exit(1)})
