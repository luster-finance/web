import json,gzip,statistics as st,collections
from pathlib import Path
results=[]
for fn in ['default','attached']:
 actions=json.loads(Path('rc7-timeline-'+fn+'.json').read_text())
 events=json.load(gzip.open('rc7-trace-'+fn+'.json.gz'))['traceEvents']
 clicks=sorted((e for e in events if e['name']=='trial.click'),key=lambda e:e['ts'])
 for a,mark in zip(actions,clicks):
  t=a['t0'];st0=mark['ts']+1000*(t-a['events'][0]['t']);f=next(e for e in a['frames'] if float(e['op'])<1);old=f['t']-t;tl=[e for e in events if st0<=e['ts']<=st0+1000*(old+90)]
  on=lambda n:next(e['t']-t for e in a['events'] if e['name']==n)
  draw=[round((e['ts']-st0)*.001,2) for e in tl if e['name']=='Display::DrawAndSwap']
  summary={}
  for e in tl:
   if e['tid']!=mark['tid'] or e['ts']>st0+1000*old or not e.get('dur'):continue
   if e['name'] in ['RunTask','Layout','UpdateLayoutTree','Paint','PrePaint','Layerize','Commit','FunctionCall','RunMicrotasks','AnimationFrame::Render','FireAnimationFrame']:
    summary.setdefault(e['name'],[]).append((round((e['ts']-st0)*.001,1),round(e['dur']*.001,1)))
  results.append(dict(case=fn,path=a['path'],route=round(on('route'),1),ready=round(on('ready'),1),attached=round(on('attached'),1),first=round(old,1),frames=[(round(e['t']-t,1),round(e['ct'],2),e['pending']) for e in a['frames'][:3]],draw=draw,intervals={k:sorted(v,key=lambda x:-x[1])[:3] for k,v in summary.items()}))
Path('rc7-timeline-cost.json').write_text(json.dumps(results,indent=2))
for r in results:
 if r['path']=='/':print(r['case'],r['attached'],r['route'],r['ready'],r['first'],r['draw'][:4],{k:r['intervals'].get(k,[])[:1] for k in ['RunTask','UpdateLayoutTree','Layout','PrePaint','Paint','Layerize','Commit']})
