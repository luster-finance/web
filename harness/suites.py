import json,sys,collections
from pathlib import Path
data=json.loads(Path(sys.argv[1]).read_text())
def walk(s):
 for spec in s.get('specs',[]):
  for t in spec['tests']:
   rs=t['results']; status=t['status'];err=next((r.get('error',{}).get('message','') for r in rs if r.get('error')), '')
   yield [t['projectName'],spec['title'],status,','.join(r['status'] for r in rs),err.replace('\n',' ')[:530]]
 for sub in s.get('suites',[]):yield from walk(sub)
print('project\tcase\tstatus\tresult\terror')
for r in walk(data): print(*r,sep='\t')
