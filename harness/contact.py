import ast,re,subprocess,json
from pathlib import Path
d=Path(__file__).resolve().parents[1]
out=d/'contacts';out.mkdir(exist_ok=True)
for line in (d/'compare.log').read_text().splitlines():
 match=re.match(r'(\S+) (\[.*?\]) (\[.*?\])',line)
 if not match:continue
 device=match[1];mobile=device.endswith('-sp')
 for folder,times in zip(['isolated-before','candidate'],[ast.literal_eval(match[2]),ast.literal_eval(match[3])]):
  if (out/f'{device}-{folder}.jpg').exists() and (mobile or (out/f'{device}-{folder}.full-height').exists()):continue
  video=json.loads((d/folder/device/'run.json').read_text())['video']
  rowfiles=[]
  for dest,t in zip(['Market','Profile','Gacha'],times):
   destfile=out/f'{device}-{folder}-{dest}.jpg';rowfiles.append(str(destfile))
   # All pixels of the upper portion, with enough height for the mobile Gacha title.
   vf='crop=iw:'+('350' if mobile else '900')+':0:0,scale='+('175' if mobile else '420')+':-1,tile=7x1'
   subprocess.run(['ffmpeg','-v','error','-y','-ss',str(max(0,t-.04)),'-i',video,'-vf',vf,'-frames:v','1','-q:v','2',str(destfile)],check=True)
  joined=out/f'{device}-{folder}.jpg'
  subprocess.run(['magick',*rowfiles,'-append',str(joined)],check=True)
  if not mobile:(out/f'{device}-{folder}.full-height').touch()
