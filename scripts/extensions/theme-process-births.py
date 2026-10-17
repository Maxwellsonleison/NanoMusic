"""Read-only, bounded macOS process-birth diagnostics; never a product dependency.
Public libproc supplies birth/parent identity. An optional, non-public libSystem
responsibility symbol is diagnostic-only; unavailability remains explicit.
LaunchServices fields are allowlisted: no audit tokens, environment or URLs.
"""
import argparse, concurrent.futures, ctypes, json, pathlib, re, subprocess, time

class BSDInfo(ctypes.Structure):
    _fields_ = [(x, ctypes.c_uint32) for x in ['flags','status','xstatus','pid','ppid','uid','gid','ruid','rgid','svuid','svgid','reserved']] + [('comm',ctypes.c_char*16),('name',ctypes.c_char*32)] + [(x,ctypes.c_uint32) for x in ['nfiles','pgid','pjobc','tdev','tpgid']] + [('nice',ctypes.c_int32),('startSec',ctypes.c_uint64),('startUsec',ctypes.c_uint64)]

lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
lib.proc_pidinfo.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int];lib.proc_pidinfo.restype=ctypes.c_int
lib.proc_pidpath.argtypes=[ctypes.c_int,ctypes.c_void_p,ctypes.c_uint32];lib.proc_pidpath.restype=ctypes.c_int
responsibility=getattr(lib,'responsibility_get_pid_responsible_for_pid',None)
if responsibility: responsibility.argtypes=[ctypes.c_int];responsibility.restype=ctypes.c_int

def process_identity(pid):
    b=BSDInfo();size=lib.proc_pidinfo(pid,3,0,ctypes.byref(b),ctypes.sizeof(b))
    if size!=ctypes.sizeof(b) or b.pid!=pid:return None
    buf=ctypes.create_string_buffer(4096);lib.proc_pidpath(pid,buf,len(buf))
    return {'pid':pid,'ppid':b.ppid,'status':b.status,'flags':b.flags,'birthSec':b.startSec,'birthUsec':b.startUsec,'birthKey':f'{pid}:{b.startSec}:{b.startUsec}','executable':buf.value.decode(errors='replace')}

def parse_ls(text):
    out={}
    for key in ['pid','LSDisplayName','CFBundleIdentifier','LSApplicationMemberCoalitionIDKey','LSASN','LSCheckInTime*']:
        match=re.search('^"'+re.escape(key)+'"=(.*)$',text,re.M)
        if match:
            value=match.group(1)
            try:value=json.loads(value)
            except (ValueError,TypeError):pass
            out[key]=value
    return out

def ls_metadata(pid,key):
    at=round(time.time()*1000);before=process_identity(pid)
    if not before or before['birthKey']!=key:return {'at':at,'valid':False,'reason':'exited or reused before LS read'}
    try:
        p=subprocess.run(['/usr/bin/lsappinfo','info','-long','-app',str(pid)],capture_output=True,text=True,timeout=3)
        fields=parse_ls(p.stdout);after=process_identity(pid)
        return {'at':at,'endedAt':round(time.time()*1000),'fields':fields,'valid':bool(after and after['birthKey']==key and fields.get('pid')==pid),'exitCode':p.returncode}
    except subprocess.TimeoutExpired:return {'at':at,'valid':False,'reason':'LS timeout'}

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--output',required=True);parser.add_argument('--duration-ms',type=int,default=1500000);parser.add_argument('--interval-ms',type=int,default=100);args=parser.parse_args()
    root=pathlib.Path(args.output);root.mkdir(parents=True)
    target=root/'process-births.json';started=round(time.time()*1000);records={};samples=[];errors=[];futures={};pool=concurrent.futures.ThreadPoolExecutor(max_workers=4)
    result={'startedAt':started,'plan':{'intervalMs':args.interval_ms,'bsdInfoBytes':ctypes.sizeof(BSDInfo),'responsibilitySymbolAvailable':bool(responsibility),'responsibilityScope':'Optional non-public OS export, diagnostic-only, not product/API contract','LSFields':'Allowlisted display/bundle/coalition/ASN/PID; no audit token or environment','limits':'Polling can miss births shorter than interval; PPID/coalition alone are not ownership. LS registration may lag; missing/reused PID is unresolved.'},'processes':records,'samples':samples,'errors':errors}
    def save():
        tmp=root/'process-births.partial';tmp.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n');tmp.replace(target)
    last_save=0;first=True
    try:
        while round(time.time()*1000)-started<args.duration_ms and not (root/'stop.json').exists():
            at=round(time.time()*1000);p=subprocess.run(['/bin/ps','-axo','pid=,ppid=,stat=,rss=,time=,comm='],capture_output=True,text=True,timeout=4);rows=[]
            for line in p.stdout.splitlines():
                m=re.match(r'^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+(.+)$',line)
                if not m or not re.search(r'WebKit\.(WebContent|GPU|Networking)|/nanomusic$',m[6]):continue
                pid=int(m[1]);identity=process_identity(pid)
                if not identity:continue
                key=identity['birthKey'];rows.append({'pid':pid,'birthKey':key,'stat':m[3],'rssKiB':int(m[4]),'cpuTime':m[5]})
                if key not in records:
                    resp=responsibility(pid) if responsibility else None
                    records[key]={**identity,'firstSeenAt':at,'lastSeenAt':at,'preexisting':first,'sampleCount':0,'responsiblePid':resp,'responsibleIdentity':process_identity(resp) if resp and resp>0 else None,'ls':[]}
                record=records[key];record['lastSeenAt']=at;record['sampleCount']+=1
                attempts=len(record['ls']);age=at-record['firstSeenAt']
                if key not in futures and attempts<4 and (attempts==0 or age>=[0,500,1500,5000][attempts]):futures[key]=pool.submit(ls_metadata,pid,key)
            for key,future in list(futures.items()):
                if future.done():records[key]['ls'].append(future.result());del futures[key]
            samples.append({'psStartedAt':at,'at':round(time.time()*1000),'processes':rows});first=False
            if at-last_save>=1000:save();last_save=at
            time.sleep(max(0,args.interval_ms/1000-(time.time()*1000-at)/1000))
    except Exception as e:errors.append(repr(e));raise
    finally:
        pool.shutdown(wait=True)
        for key,future in futures.items():records[key]['ls'].append(future.result())
        result['endedAt']=round(time.time()*1000);save()

if __name__=='__main__':main()
