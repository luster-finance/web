from pathlib import Path
import sys,json,math,statistics
print('file\trtt\tside\troute\tn\tselectedDOM_median_ms\tfirst_paint_median_ms\tfirst_paint_p95_ms\tclick_median_ms\tcommit_median_ms\tcommitpix_median_ms\tfirst_response_missing\tpixel_above_50\told_style_changed\tload1_median')
for f in sys.argv[1:]:
 data=[r for r in json.loads(Path(f).read_text()) if r['i']>=0];pid=Path(f).parent.name+'/'+Path(f).name
 for rtt,k,path in sorted(set((r['rtt'],r['key'],r['path']) for r in data)):
  g=[r for r in data if (r['rtt'],r['key'],r['path'])==(rtt,k,path)]
  quant=lambda arr,p: round(sorted(arr)[math.ceil(len(arr)*p)-1],2) if arr else 'n/a'
  pick=lambda fn:[v for r in g if (v:=fn(r)) is not None]
  px=pick(lambda r:(r['pixel'] or {}).get('firstResponse'))
  print(pid,rtt,k,path,len(g),quant(pick(lambda r:r['selectedDom']),.5),quant(px,.5),quant(px,.95),quant(pick(lambda r:r['click']),.5),quant(pick(lambda r:r['commit']),.5),quant(pick(lambda r:(r['pixel'] or {}).get('firstCommitted')),.5),len(g)-len(px),sum(p>50 for p in px),sum(r['oldChange'] is not None for r in g),quant(pick(lambda r:r['load'][0]),.5),sep='\t')
