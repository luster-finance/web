from PIL import Image,ImageDraw,ImageStat
import base64,gzip,io,json
from pathlib import Path
a=json.load(gzip.open('rc5-one-trace.json.gz'))['traceEvents']
click=next(e['ts'] for e in a if e['name']=='trial.click')
ts=lambda e:round((e['ts']-click)*.001,3)
frames=sorted((e for e in a if e['name']=='Screenshot'),key=ts)
items=[];images=[]
for e in frames:
 im=Image.open(io.BytesIO(base64.b64decode(e['args']['snapshot']))).convert('RGB')
 col=[round(n,2) for n in ImageStat.Stat(im.crop((79,92,92,104))).mean]
 items.append({'ms':ts(e),'markerRGB':col})
 images.append(im)
cols=6;out=Image.new('RGB',(cols*230,524),'#fff');draw=ImageDraw.Draw(out)
for j,target in enumerate([-35,55,101,201,505,840]):
 i=min(range(len(items)),key=lambda i:abs(items[i]['ms']-target));out.paste(images[i],(j*230,24));draw.text((j*230+5,5),str(items[i]['ms'])+' ms',fill='black')
out.save('rc5-filmstrip.png')
r={'marks':{e['name']:ts(e) for e in a if e['name'].startswith('trial.')},'frames':items,'draws':[ts(e) for e in a if e['name']=='Display::DrawAndSwap' and 0<ts(e)<150]}
Path('rc5-trace-pixels.json').write_text(json.dumps(r,indent=2))
print(r['marks'],r['draws'],items[:6])
