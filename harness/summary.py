from pathlib import Path
from collections import Counter
from math import ceil
import json,sys
rows=[r for f in sys.argv[1:] for r in json.loads(Path(f).read_text()) if r['i']>=0]
metrics={'tab DOM':lambda r:r['selectedDom'],'first visual':lambda r:(r['pixel'] or {}).get('firstResponse'),'body committed':lambda r:r['commit'],'committed first pixel':lambda r:(r['pixel'] or {}).get('firstCommitted'),'old computed style':lambda r:r['oldChange']}
print('version\tmode\trtt_ms\tcpu\tmetric\toperations\tmissing\tp50_ms\tp95_ms\tmax_ms\tfirst_visual_over_50\twrong\terrors\tdocuments\tpost_press_rsc\tmax_cls\tload1_min_max')
for key in sorted(set((r['key'],r['mode'],r['rtt'],r['cpu']) for r in rows)):
 g=[r for r in rows if (r['key'],r['mode'],r['rtt'],r['cpu'])==key];loads=[r['load'][0] for r in g]
 for label,metric in metrics.items():
  values=sorted(x for r in g if (x:=metric(r)) is not None)
  q=lambda p:round(values[ceil(p*len(values))-1],2) if values else 'n/a'
  print(*key,label,len(g),len(g)-len(values),q(.5),q(.95),q(1),sum((metrics['first visual'](r) or 0)>50 for r in g) if key[1]=='record' else 'n/a',sum(not r['correct'] for r in g),sum(len(r['errors']) for r in g),sum(t=='document' for r in g for t,u in r['requests']),sum('_rsc=' in u for r in g for _,u in r['requests']),round(max(r['end']['cls'] for r in g),4),f'{min(loads):.2f}..{max(loads):.2f}',sep='\t')
