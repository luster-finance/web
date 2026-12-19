import {chromium,devices} from "playwright"
const browser=await chromium.launch()
for(const phase of ["rapid","settled"]){
  for(const [side,port] of [["before",5194],["after",5196]]){
    const ctx=await browser.newContext({...devices["iPhone 14"],defaultBrowserType:"chromium"})
    const p=await ctx.newPage()
    await p.addInitScript(()=>{
      const events=[]
      window.control=events
      document.addEventListener("click",e=>{
        const a=e.target.closest("a")
        if(!a?.matches(".prize"))return
        const content=document.getElementById("content")
        events.push({event:"coin",enter:content?.dataset.routeEnter,animations:content?.getAnimations().map(x=>({name:x.animationName,time:x.currentTime}))})
      },true)
      const start=document.startViewTransition.bind(document)
      document.startViewTransition=(update)=>{
        events.push({event:"start"})
        const tr=start(update)
        void tr.ready.then(()=>events.push({event:"ready"}),error=>events.push({event:"skipped",message:error.message}))
        return tr
      }
    })
    await p.goto("http://127.0.0.1:"+port+"/?lang=en")
    await p.locator(".ticker[data-mode='run']").waitFor({timeout:15000})
    const market=p.getByRole("navigation",{name:"Main"}).getByRole("link",{name:"Market",exact:true})
    await market.click()
    const coin=p.locator(".market-catalog .prize").first()
    if(phase==="settled"){
      await coin.waitFor()
      await p.evaluate(async()=>{
        await new Promise(requestAnimationFrame)
        await Promise.allSettled(document.querySelector("#content").getAnimations().map(a=>a.finished))
      })
      await coin.click()
    }else{
      await coin.evaluate(e=>e.click())
    }
    await p.waitForURL("**/coins/**")
    await p.waitForTimeout(1000)
    console.log(JSON.stringify({phase,side,events:await p.evaluate(()=>window.control),url:p.url()}))
    await ctx.close()
  }
}
await browser.close()
