import pathlib,struct,subprocess,json
from PIL import Image,ImageDraw
ev=pathlib.Path('/tmp/lus121-motion.eZfZlU')
def marker(im,green):
 box=im.crop((0,65,im.width,min(260,im.height)))
 pixels=box.load(); hits=[]
 for y in range(box.height):
  for x in range(box.width):
   r,g,b=pixels[x,y][:3]
   if (g>245 and r<12 and b<12) if green else (r>245 and g<12 and b<12): hits.append((x,y+65))
 return tuple(round(sum(q[i] for q in hits)/len(hits)) for i in [0,1]) if hits else None
rows=[]
for d in sorted((ev/'rc4-live-pixels').iterdir()):
 base=Image.open(d/'before.png').convert('RGB');end=Image.open(d/'t870.png').convert('RGB')
 old=marker(base,False);new=marker(end,True)
 if old is None or new is None:raise ValueError(str(d))
 for t in [85,160,300,550,870]:
  im=Image.open(d/f't{t}.png').convert('RGB')
  rgb=im.getpixel(new); oldrgb=im.getpixel(old)
  rows.append(dict(project=d.name,t=t,old=oldrgb,new=rgb,redStrength=oldrgb[0]-oldrgb[1],greenStrength=rgb[1]-rgb[0]))
(evp:=ev/'rc4-paint.json').write_text(json.dumps(rows,indent=2))
for k in sorted({x['project'] for x in rows}):print(k,[(x['t'],x['redStrength'],x['greenStrength']) for x in rows if x['project']==k])
