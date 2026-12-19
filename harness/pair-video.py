from pathlib import Path
import subprocess,json,sys
old,new,out=map(Path,sys.argv[1:]);out.mkdir(parents=True,exist_ok=True)
def sync(file):
 pixels=subprocess.check_output(['ffmpeg','-v','error','-i',str(file),'-vf','crop=6:6:0:0,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-'])
 times=[]
 for i in range(0,len(pixels),3):
  rgb=pixels[i:i+3]
  if len(times)<3 and rgb[len(times)]>130 and max(rgb[(len(times)+1)%3],rgb[(len(times)+2)%3])<110:times.append(i//3/25)
 return times
for device in ['chromium-pc','chromium-sp','webkit-pc','webkit-sp']:
 a,b=[Path(json.loads((d/device/'run.json').read_text())['video']) for d in [old,new]]
 t0,t1=sync(a),sync(b)
 if len(t0)!=3 or len(t1)!=3:raise SystemExit((device,t0,t1))
 opts=[];pre=[];seq=[]
 for i,(left,right) in enumerate(zip(t0,t1)):
  for j,(inputfile,time) in enumerate([(a,left),(b,right)]):
   opts+=['-ss',str(max(0,time-.16)),'-t','1.14','-i',str(inputfile)]
   pre.append(f'[{2*i+j}:v]setpts=PTS-STARTPTS[v{i}{j}]')
  pre.append(f'[v{i}0][v{i}1]hstack[v{i}]');seq.append(f'[v{i}]')
 pre.append(''.join(seq)+'concat=n=3:v=1:a=0[result]')
 subprocess.run(['ffmpeg','-y','-v','error',*opts,'-filter_complex',';'.join(pre),'-map','[result]','-c:v','h264_videotoolbox','-b:v','8M','-pix_fmt','yuv420p','-movflags','+faststart',str(out/(device+'.mp4'))],check=True)
 subprocess.run(['ffmpeg','-y','-v','error','-i',str(old/device/'100ms.png'),'-i',str(new/device/'100ms.png'),'-filter_complex','hstack','-frames:v','1',str(out/(device+'.png'))],check=True)
 print(device,t0,t1)
