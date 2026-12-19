import json,subprocess,time,datetime,os,sys
from pathlib import Path
out=Path(sys.argv[1]);stop=Path(sys.argv[2])
while not stop.exists():
 ps=subprocess.check_output(['ps','-axo','pid,ppid,pcpu,command'],text=True)
 proc={}
 for l in ps.splitlines()[1:]:
  w=l.split(None,3)
  if len(w)<4:continue
  pid,ppid,cpu,cmd=w;proc[int(pid)]=(int(ppid),float(cpu),cmd)
 def chain(pid):
  seen=set();parts=[]
  while pid in proc and pid not in seen:
   seen.add(pid);p,_,cmd=proc[pid];parts.append(cmd if len(cmd)<500 and '\n' not in cmd else cmd[:80]);pid=p
  return ' '.join(parts)
 groups={}
 for pid,(_,cpu,cmd) in proc.items():
  if not any(k in cmd.split(' --',1)[0][:260] for k in ['chrome-headless-shell','headless_shell','Playwright.app','pw_run.sh','ffmpeg-mac','MiniBrowser','PlaywrightPlatform.framework']): continue
  tree=chain(pid)
  kind=('LUS128 timing' if ('harness/official-trusted' in tree or 'harness/trusted.mjs' in tree) else 'other headless')
  if 'lus-127' in tree or 'lus127' in tree:kind='LUS127'
  groups[kind]=groups.get(kind,0)+cpu
 with out.open('a') as f:print(json.dumps({'time':datetime.datetime.now().astimezone().isoformat(timespec='seconds'),'load':os.getloadavg(),'cpu':groups}),file=f)
 time.sleep(5)
