import json,sys,math
from pathlib import Path
from datetime import datetime
d=Path(__file__).resolve().parents[1]
def pct(arr,f=.95):
 v=sorted(x for x in arr if x is not None)
 return f'{v[math.ceil(f*len(v))-1]:.2f}' if v else 'n/a'
def read(files):return [v for file in files for v in json.loads(file.read_text()) if v['i']>=0]
def frame(t):
 p=t.get('pixel') or {};return [t['selectedDom'],p.get('firstResponse'),t['commit'],p.get('firstCommitted')]
def plot(group,label):
 print(f'### {label}\n')
 print('| 条件と版 | n | 選択DOM | 初反応 | 本文確定 | 確定本文の初画素 | 初反応の欠測 | 50ms超 |')
 print('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
 for mode in sorted(set(t['mode'] for t in group),reverse=True):
  for rtt in [0,150,400]:
   for k in ['before','after']:
    rows=[t for t in group if t['mode']==mode and t['rtt']==rtt and t['key']==k]
    if not rows:continue
    measure=list(zip(*map(frame,rows)));names={'before':'現行','after':'候補'}
    print('|', ' / '.join([('制限なし' if not rtt else f'RTT{rtt}ms・CPU4倍'),names[k],('録画あり' if mode=='record' else '録画なし')]),'|', len(rows),'|',' | '.join(pct(a) for a in measure),'|',sum(x is None for x in measure[1]) if mode=='record' else '対象外','|',sum(x>50 for x in measure[1] if x is not None) if mode=='record' else '対象外','|')
 print()
po=read([d/'baseline/record.json']);a=read([d/'paired'/f'{mode}.json' for mode in ['clean','record']])
print('# LUS-128 実タップ測定\n')
print('単位はms、各値はp95（nearest rank）。実タップのpointerdownから測定した。各条件で3件の先読み用操作を捨て、ガチャ→Market→Profile→ガチャの順で各版30操作。計測に入った個票は全件集計。旧本文の計算値変化は別列で記録。録画なしの画素時刻は対象外。\n')
plot(po,'公開版単独');plot(a,'初回の交互比較')
q=read([d/'quiet'/f'{mode}-{rtt}.json' for mode in ['clean','record'] for rtt in [0,150,400] if (d/'quiet'/f'{mode}-{rtt}.json').exists()])
if q:plot(q,'ホスト調整後の交互比較')
