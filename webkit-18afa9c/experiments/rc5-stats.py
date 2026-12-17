import json,math,statistics
from pathlib import Path
def read(s): return json.loads(Path(s).read_text())
def q(xs,p=.95):
 xs=sorted(x for x in xs if x is not None)
 return round(xs[math.ceil(len(xs)*p)-1],1) if xs else None
for g in read('rc5-pm.json'):
 a=g['samples'][3:];print('PM',g['label'],len(a),[round(r['onset'],1) for r in g['samples'][:3]],q([r['onset'] for r in a]),sum(r['onset'] is None for r in a),sum(not r['reached'] for r in a),sum(sum(r['requests'].values()) for r in a),sum(r['cls'] for r in a),sum(len(r['errors']) for r in a))
for split in [False,True]:
 a=[r for r in read('rc5-visible.json') if r['split']==split and r['i']>=0]
 print('DETAIL',split,len(a),sum(r['firstFrame']['active'] for r in a),{v:q([r[v] for r in a]) for v in ['actual','first','selected']},{k:q([dict(r['marks']).get(k) for r in a]) for k in ['p.update.begin','p.update.end','p.ready','trial.publish','p.url','p.route']},'oldDom',sum(r['domPath']!=r['path'] for r in a),'afterOld',sum(r['actual']<dict(r['marks'])['trial.publish'] for r in a),'oldBeforeDomLead',q([dict(r['marks'])['trial.publish']-r['actual'] for r in a],.50),'err',sum(r['path']!=r['reached'] for r in a))
