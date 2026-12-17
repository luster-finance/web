const {chromium}=require('/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright')
const fs=require('node:fs')
async function run(){
const b=await chromium.launch(),rows=[]
for(const path of ['/market','/','/profile']){
const p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:1})
await p.goto('http://127.0.0.1:5213'+path+'?lang=en',{waitUntil:'networkidle'});await p.waitForTimeout(700)
const stem='rc7-'+({'/':'gacha','/market':'market','/profile':'profile'}[path])
const req=[];p.on('request',r=>{if(['image','media'].includes(r.resourceType()))req.push([r.resourceType(),new URL(r.url()).pathname])})
await p.evaluate(()=>{const orig=Element.prototype.animate;Element.prototype.animate=function(f,o){const a=orig.call(this,f,o);if(this.matches('[data-menu-ghost],#content')){a.pause();a.currentTime=0;a.play=()=>{a.pause();a.currentTime=0}}return a}})
await p.screenshot({path:stem+'-before.png'})
const before=await p.evaluate(()=>({title:(()=>{const r=new Range();r.selectNodeContents(document.querySelector('#content h1'));return r.getBoundingClientRect().toJSON()})(),nav:document.querySelector('#main-navigation').getBoundingClientRect().toJSON(),header:document.querySelector('.site-header').getBoundingClientRect().toJSON(),oldImages:[...document.querySelectorAll('#content img')].filter(i=>{const r=i.getBoundingClientRect();return r.bottom>52&&r.top<785&&i.complete&&i.naturalWidth}).map(i=>i.currentSrc),ticker:document.querySelector('.pulls')&&getComputedStyle(document.querySelector('.pulls')).transform}))
await p.evaluate(path=>document.querySelector('#main-navigation a[data-locale-path="'+path+'"]').click(),path==='/profile'?'/':'/profile')
await p.waitForSelector('[data-menu-ghost]')
const after=await p.evaluate(()=>{const g=document.querySelector('[data-menu-ghost]');const text=[...g.querySelectorAll('span')].find(e=>['Luster Coin Pack','Market','Profile'].includes(e.textContent.trim()));return {title:text&&(()=>{const r=new Range();r.selectNodeContents(text);return r.getBoundingClientRect().toJSON()})(),header:document.querySelector('.site-header').getBoundingClientRect().toJSON(),nav:document.querySelector('#main-navigation').getBoundingClientRect().toJSON(),elements:g.querySelectorAll('*').length,interactive:g.querySelectorAll('a,button,input,textarea,select,form,[tabindex],[name],[id],iframe,video,canvas').length,inert:g.inert,hidden:g.getAttribute('aria-hidden'),images:[...g.querySelectorAll('img')].map(i=>i.currentSrc),pointer:getComputedStyle(g).pointerEvents}})
await p.addStyleTag({content:'[data-menu-ghost]{opacity:1!important;filter:none!important} #content{opacity:0!important}'});await p.screenshot({path:stem+'-old.png'});rows.push({path,before,after,req});await p.close();fs.writeFileSync('rc7-visual.json',JSON.stringify(rows,null,2))
}await b.close()
}run().catch(e=>{console.error(e);process.exit(1)})
