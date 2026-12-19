from datetime import datetime,timezone,timedelta
from pathlib import Path
import json,sys
jst=timezone(timedelta(hours=9))
print('run\tcondition\tside\tn\tfirst_JST\tlast_JST\t09_51_00_to_09_52_59_count\tvisual_over_50\tover_50_i_ms')
for filename in sys.argv[1:]:
 data=[r for r in json.loads(Path(filename).read_text()) if r['i']>=0]
 for rtt in sorted({r['rtt'] for r in data}):
  for k in ['before','after']:
   g=[r for r in data if r['rtt']==rtt and r['key']==k]
   if not g:continue
   ts=[datetime.fromtimestamp(r['epoch']/1000,jst).isoformat(timespec='milliseconds') for r in g]
   large=[(r['i'],round(r['pixel']['firstResponse'],2)) for r in g if r['pixel'] and (r['pixel']['firstResponse'] or 0)>50]
   print(filename,rtt,k,len(g),min(ts),max(ts),sum('T09:51' in t or 'T09:52' in t for t in ts),len(large),','.join(f'{a}={b}' for a,b in large),sep='\t')
