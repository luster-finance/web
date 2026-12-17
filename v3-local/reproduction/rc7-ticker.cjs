const {chromium}=require('/Users/asumayamada/orca/workspaces/web/lus-121-menu-motion/node_modules/playwright')
const {writeFileSync}=require('node:fs')
;(async()=>{const b=await chromium.launch(),p=await b.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true})
await p.goto('http://127.0.0.1:5213/?lang=en',{waitUntil:'networkidle'});await p.waitForFunction(()=>document.querySelector('.ticker[data-mode=run] .pulls')?.getAnimations().length)
const report=await p.evaluate(()=>{
 const bounds=n=>{const r=new Range();r.selectNodeContents(n);const b=r.getBoundingClientRect();return{t:n.textContent.trim(),x:b.x,y:b.y,w:b.width,h:b.height}}
 const nodes=el=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);const a=[];while(w.nextNode()){const n=w.currentNode;if(n.textContent.trim())a.push(bounds(n))}return a}
 const track=document.querySelector('.pulls'),clip=document.querySelector('.ticker').getBoundingClientRect();const old=nodes(track).filter(q=>q.x+q.w>clip.left&&q.x<clip.right&&q.y<innerHeight-56&&q.y>52)
 const transform=getComputedStyle(track).transform
 document.querySelector('#main-navigation a[data-locale-path="/market"]').click()
 const ghost=document.querySelector('[data-menu-ghost]'),clone=nodes(ghost)
 return {transform,items:old.map(q=>{const v=clone.filter(n=>n.t===q.t).sort((a,b)=>Math.hypot(a.x-q.x,a.y-q.y)-Math.hypot(b.x-q.x,b.y-q.y))[0];return {...q,dx:v?v.x-q.x:null,dy:v?v.y-q.y:null}})}
 });writeFileSync('rc7-ticker.json',JSON.stringify(report,null,2));await b.close()})().catch(e=>{console.error(e);process.exit(1)})
