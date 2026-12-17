import json,math,statistics
from pathlib import Path
def q(xs,p=.95):
 xs=sorted(x for x in xs if x is not None)
 return round(xs[math.ceil(len(xs)*p)-1],1) if xs else None
def sl(rows,cond,key):return [r for r in rows if (r['rtt'],r['key'])==(cond,key) and r['i']>=0]
def val(rows,k):return [r.get(k) for r in rows]
def miss(rows,k):return sum(r.get(k) is None for r in rows)
def fmt(v):return f'{v:.1f}' if isinstance(v,(int,float)) else '—'
def stats():
 sx=json.loads(Path('rc7-style.json').read_text());p=Path('rc7-pixels.json');px=json.loads(p.read_text()) if p.exists() else []
 out=['# Design v3 の計測','', 'SP390×844、Chromium '+sx[0]['engine']+'。同じMacの新規コンテキストで順序を入れ替えながら、各リンクを1回ずつ暖機してから30操作、1200ms間隔。v2は固定Worker 11f80e54（2edddecf2736bfa39625f81333da7a5737f849f1）。v3は同じPR-previewモードのローカル試作で、製品head c234957には含まれない。','', '|条件|版|スタイル n|検出 p95 ms|旧スタイル初変化 p95 ms|クリック同期 p95 ms|画素 n|旧画素初変化 p95 ms|未計測 スタイル/画素|誤遷移・文書/RSC/Privy・CLS・エラー（スタイル試行）|','|---|---|---:|---:|---:|---:|---:|---:|---|---|']
 for cond in [0,150,400]:
  for key in ['v2','v3']:
   a=sl(sx,cond,key);b=sl(px,cond,key)
   if not a:continue
   costs='/'.join(str(sum(r[k] for r in a)) for k in ['doc','rsc','privy']);errors=sum(len(r['errors']) for r in a)
   out.append('|'+('制限なし' if not cond else f'RTT{cond}＋CPU4倍')+f'|{key}|{len(a)}|'+fmt(q(val(a,'detected')))+'|'+fmt(q(val(a,'actual')))+'|'+fmt(q(val(a,'syncClick')))+f'|{len(b)}|'+fmt(q(val(b,'actualPixel')))+f'|{miss(a,"actual")}/{miss(b,"actualPixel")}|{sum(not r["reached"] for r in a)}・{costs}・{max(val(a,"deltaCLS"))}・{errors}|')
 out+=['','合否はタップ直前から、表示中の旧本文のopacityが1未満かblurが正になった最初のrAFまでのp95で判定する。アニメーションが列挙できた時刻は別の列に示した。画素試行はCDP PNGスクリーンキャストを使い、旧本文に付けた黒い小領域の3×3画素を読む。押す前の黒を確認し、元の画素から最初に1階調以上変化した取得フレームの時刻を記録した。画素試行は採取負荷と間引きの影響を受ける。スタイル試行中に画面の録画・画素取りをしていない。','', '## 行き先別のスタイル変化（p95 ms）','','|負荷|版|Market|Profile|Gacha|','|---|---|---:|---:|---:|']
 for cond in [0,150,400]:
  for key in ['v2','v3']:
   a=sl(sx,cond,key);out.append(f'|{cond}|{key}|'+('|'.join(fmt(q([r['actual'] for r in a if r['path']==path])) for path in ['/market','/profile','/']))+'|')
 out+=['','画像リクエスト、初回、各操作の行き先・フォーカス、CLS、コンソール・ページエラー、ホスト負荷は各JSON行に収録。画像リクエストには通常の行き先が描画に使用した画像も含まれる。']
 return '\n'.join(out)+'\n'
if __name__=='__main__': print(stats())
