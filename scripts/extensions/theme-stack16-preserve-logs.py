"""Hold read-only FDs for owned stack logs; copy stable final bytes after all bound processes exit."""
import pathlib,json,os,sys,time,subprocess,hashlib,importlib.util,stat
repo=pathlib.Path(__file__).resolve().parents[2];root=pathlib.Path(sys.argv[1]);dest=pathlib.Path(sys.argv[2]);dest.mkdir(parents=True,exist_ok=False);run=root/'run';b=json.loads((run/'stack-candidate-binding.json').read_text());owned=b['ownedIdentities'];spec=importlib.util.spec_from_file_location('births',repo/'scripts/extensions/theme-process-births.py');a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a);handles={};started=round(time.time()*1000);errors=[]
def save(name,x):(run/name).write_text(json.dumps(x,indent=2)+'\n')
while True:
 alive=[]
 for p in owned:
  live=a.process_identity(p['pid'])
  if not live or live['birthKey']!=p['birthKey']:continue
  alive.append(p['pid']);q=subprocess.run(['/usr/sbin/lsof','-p',str(p['pid']),'-Fn'],capture_output=True,text=True,timeout=5)
  for line in q.stdout.splitlines():
   if not line.startswith('n'):continue
   path=pathlib.Path(line[1:]);name=path.name
   if not name.startswith('stack-logs.'+str(p['pid'])+'.'):continue
   if path.parent.resolve()not in[pathlib.Path('/private/tmp'),(root/'stack-logs').resolve()]:continue
   key=str(path)
   if key in handles:continue
   try:
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW);s=os.fstat(fd)
    if not stat.S_ISREG(s.st_mode):os.close(fd);continue
    handles[key]={'fd':fd,'pid':p['pid'],'path':key,'openedAt':round(time.time()*1000),'inode':s.st_ino,'openedSize':s.st_size}
   except OSError as e:errors.append({'path':key,'error':str(e)})
 save('raw-log-fds-armed.json',{'at':round(time.time()*1000),'alive':alive,'opened':[{k:v for k,v in x.items()if k!='fd'}for x in handles.values()],'errors':errors,'scope':'Read-only FDs, no target pause. No log bytes read/copied until all exact birth-bound processes exit.'})
 if not alive:break
 if time.time()*1000-started>900000:raise TimeoutError('Owned diagnostic did not exit')
 time.sleep(.5)
results=[]
for x in handles.values():
 fd=x.pop('fd');before=os.fstat(fd);target=dest/pathlib.Path(x['path']).name;h=hashlib.sha256();count=0
 with target.open('xb')as f:
  while True:
   data=os.read(fd,1048576)
   if not data:break
   f.write(data);h.update(data);count+=len(data)
 after=os.fstat(fd);os.close(fd);results.append({**x,'bytes':count,'sha256':h.hexdigest(),'sourceLinksAfterExit':before.st_nlink,'sourceSizeBefore':before.st_size,'sourceSizeAfter':after.st_size,'sourceMtimeBefore':before.st_mtime_ns,'sourceMtimeAfter':after.st_mtime_ns,'stableAfterAllBoundExits':before.st_size==after.st_size==count and before.st_mtime_ns==after.st_mtime_ns,'copiedTo':str(target)})
save('raw-log-preservation.json',{'at':round(time.time()*1000),'files':results,'errors':errors,'scope':'Final descriptor contents after all owned birth-bound processes exit, including files unlinked at exit. No target suspension or writes. Ignored local cache, not Git/off-device backup.'});print(json.dumps({'files':len(results),'bytes':sum(x['bytes']for x in results),'stable':all(x['stableAfterAllBoundExits']for x in results)}))
