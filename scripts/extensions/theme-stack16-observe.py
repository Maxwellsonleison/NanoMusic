"""Bounded, read-only full-stack diagnostic. Never changes product permissions or GC."""
import pathlib,json,time,sys,subprocess,hashlib,re,importlib.util
repo=pathlib.Path(__file__).resolve().parents[2];root=pathlib.Path(sys.argv[1]);run=root/'run';births=root/'births';raw=pathlib.Path(sys.argv[2]);raw.mkdir(parents=True,exist_ok=False)
spec=importlib.util.spec_from_file_location('births',repo/'scripts/extensions/theme-process-births.py');api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
def j(p):
 try:return json.loads(p.read_text())
 except(FileNotFoundError,json.JSONDecodeError):return None
def save(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n')
def wait_for(fn,timeout=90):
 start=time.monotonic()
 while True:
  value=fn()
  if value:return value
  if j(run/'runner-error.json'):raise RuntimeError('driver error')
  if time.monotonic()-start>timeout:raise TimeoutError('Waiting for diagnostic launch')
  time.sleep(.1)
m=wait_for(lambda:j(run/'runtime-manifest.json'));product=pathlib.Path(m['app']).stem
s=wait_for(lambda:x if (x:=j(run/'background-control/state.json'))and x.get('phases')else None);start=s['phases'][0]['at'];host=wait_for(lambda:x.get('hostPid')if(x:=j(run/'coalition-process-samples.json'))else None)
def candidates():
 d=j(births/'process-births.json')
 if not d:return
 own=[]
 for p in d['processes'].values():
  live=api.process_identity(p['pid'])
  if not live or live['birthKey']!=p['birthKey']or p['preexisting']:continue
  if any(x.get('valid')and x['fields'].get('LSDisplayName','').startswith(product)for x in p['ls']):own.append(p)
 page=[p for p in own if 'WebContent' in p['executable']];gpu=[p for p in own if '.GPU' in p['executable']]
 if len(page)==len(gpu)==1:return own,page[0],gpu[0]
owned,page,gpu=wait_for(candidates,20);pid=page['pid'];binding={'sourceCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo,text=True).strip(),'productSource':'04721827c8bcba4312af8fe685666bc3307ba1a5','qaSource':'98d2b297e2b0202f230bd9351340feda1bd51f9a','binarySha256':m['binarySha256'],'manifest':m,'hostPid':host,'rendererPid':pid,'gpuPid':gpu['pid'],'ownedIdentities':owned,'baselineAt':start,'at':round(time.time()*1000),'controllerSha256':hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest(),'policySha256':m['policySha256']};save(run/'stack-candidate-binding.json',binding)
print('BOUND',host,pid,gpu['pid'],start,flush=True);records=[]
def verify():
 p=api.process_identity(pid)
 if not p or p['birthKey']!=page['birthKey']:raise RuntimeError('Page exited/reused')
 return p
def capture(label,args,timeout=35):
 before=verify();phase=j(run/'background-control/phase.json');at=round(time.time()*1000)
 try:p=subprocess.run(args,cwd=repo,capture_output=True,text=True,timeout=timeout);stdout=p.stdout;stderr=p.stderr;code=p.returncode
 except subprocess.TimeoutExpired as e:stdout=(e.stdout or b'').decode()if isinstance(e.stdout,bytes)else(e.stdout or'');stderr='Command timeout';code='timeout'
 ended=round(time.time()*1000);after=verify();(raw/(label+'-stdout.txt')).write_text(stdout);(raw/(label+'-stderr.txt')).write_text(stderr)
 def sanitize(t):return re.sub(r'0x[0-9a-f]+','[address]',t,flags=re.I)
 (run/(label+'.txt')).write_text(sanitize(stdout));(run/(label+'-stderr.txt')).write_text(sanitize(stderr));record={'label':label,'command':args,'at':at,'endedAt':ended,'exitCode':code,'before':before,'after':after,'phaseBefore':phase,'phaseAfter':j(run/'background-control/phase.json'),'rawStdoutSha256':hashlib.sha256(stdout.encode()).hexdigest(),'scope':'Read-only query may pause/touch stack-logged process; serial, not atomic. No object content.'};records.append(record);save(run/'stack-probe-windows.json',records);print('PROBE',label,code,ended-at,flush=True);return code,stdout

def until(offset):
 while time.time()*1000<start+offset:time.sleep(.05)
until(15000)
code,text=capture('capability16k',['/usr/bin/malloc_history',str(pid),'-callTree','-noContent','-ignoreThreads','[16k]'])
missing=bool(re.search(r'no stack|not enabled|cannot|could not|unable|invalid usage|permission denied',text,re.I))
cap={'at':round(time.time()*1000),'exitCode':code,'status':'stack text captured; must validate format/coverage'if code==0 and not missing and len(text)>200 else'pending: usable WebContent stacks not established','directory':m['allocationEnvironment'].get('MallocStackLoggingDirectory'),'noPermissionEscalation':True};save(run/'stack-capability.json',cap)
if cap['status'].startswith('pending'):print('CAPABILITY_PENDING',flush=True);sys.exit(2)
for offset,label in [(60000,'anchor60'),(300000,'endpoint300')]:
 until(offset)
 capture(label+'-calltree16k',['/usr/bin/malloc_history',str(pid),'-callTree','-noContent','-ignoreThreads','[16k]'])
 capture(label+'-addresses16k',['/usr/bin/heap','--addresses=[16k]','--noContent','--quiet',str(pid)])
 capture(label+'-native',['node','scripts/extensions/theme-packaged-native-observe.mjs','--host-pid',str(host),'--renderer-pid',str(pid),'--histories','--output',str(run/(label+'-native'))],90)
print('READY_FOR_UI',round(time.time()*1000),flush=True)
