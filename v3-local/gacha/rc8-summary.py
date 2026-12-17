from pathlib import Path
import json,statistics as st
a=json.load(open('rc8-geometry.json'));rows=[]
for i in range(0,len(a),2):
 x,y=a[i:i+2]
 dif={}
 for p in ['top','deep','back','return']:
  b,c=x[p],y[p]
  arr=[(b['cards'][k],c['cards'][k]) for k in range(min(len(b['cards']),len(c['cards'])))]
  dif[p]={'maxCSSpx':max(abs(u-v) for u1,v1 in arr for attr in ['rect','img','row'] for u,v in zip(u1[attr],v1[attr])),'order':len(b['cards'])==len(c['cards']) and all(u['id']==v['id']for u,v in arr),'height':[b['height'],c['height']],'scroll':[b['scroll'],c['scroll']],'first':[b['first'],c['first']],'bar':[b['bar'],c['bar']],'navEqual':b['nav']==c['nav'],'focus':[b['focus'],c['focus']]}
 rows.append(dict(engine=x['engine'],width=x['width'],locale=x['locale'],diff=dif,enter=[x['cardFocused'],y['cardFocused']],open=[x['coin'],y['coin']],errors=x['errors']+y['errors']))
Path('rc8-geometry-summary.json').write_text(json.dumps(rows,indent=2))
for r in rows:
 d=r['diff'];print(r['engine'],r['width'],r['locale'],[d[p]['maxCSSpx'] for p in d],d['deep']['scroll'],d['back']['scroll'],d['back']['first'],d['deep']['height'],all(e['bar'][0]==e['bar'][1] for e in d.values()),r['enter'],r['open'][0]==r['open'][1],r['errors'])
