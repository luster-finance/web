// Serialize the external load gate. The measurement itself is unchanged.
import {spawnSync} from 'node:child_process';
import {readFileSync,existsSync,renameSync,appendFileSync} from 'node:fs';
const [mode,out]=process.argv.slice(2),rtt=Number(process.env.ONE);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const core='harness/official-trusted-core.mjs';
function samples(){return readFileSync('quiet/host-load.ndjson','utf8').trim().split('\n').map(a=>JSON.parse(a))}
function external(s){return (s.cpu['other headless']||0)+(s.cpu.LUS127||0)>1}
function log(msg){appendFileSync('quiet/window.log',new Date().toISOString()+' '+msg+'\n')}
function run(target,dest,runMode=mode){const ret=spawnSync(process.execPath,[core,runMode,dest],{stdio:'inherit',env:{...process.env,ONE:String(target)}});if(ret.status!==0)process.exit(ret.status||1)}
async function protectedRun(target,dest,runMode=mode){
 for(let tryNo=1; ; tryNo++){
  for(;;){const arr=samples().slice(-3);if(arr.length===3&&arr.every(s=>!external(s)))break;await sleep(5000)}
  log('start '+runMode+' RTT '+target+' trial '+tryNo);run(target,dest,runMode);
  await sleep(5500);
  const rows=JSON.parse(readFileSync(dest,'utf8')).filter(r=>r.i>=0);
  const [a,b]=[Math.min(...rows.map(r=>r.epoch)),Math.max(...rows.map(r=>r.epoch))+1200];
  const bad=samples().filter(s=>+new Date(s.time)>=a&&+new Date(s.time)<=b&&external(s));
  log('end RTT '+target+' external active sample count '+bad.length);
  if(!bad.length)return;
  renameSync(dest,dest.replace('.json','-overlap-'+tryNo+'.json'));
 }
}
if(mode==='record'&&rtt===400&&process.env.TRACE!=='1'){
 const p='quiet/record-150.json';if(existsSync(p))renameSync(p,'quiet/record-150-initial-overlap.json');
 await protectedRun(0,'quiet/record-0.json');await protectedRun(150,p);await protectedRun(400,out);
 for(const rtt of [0,150,400])await protectedRun(rtt,'quiet/clean-'+rtt+'.json','clean');
}else{run(rtt,out)}
