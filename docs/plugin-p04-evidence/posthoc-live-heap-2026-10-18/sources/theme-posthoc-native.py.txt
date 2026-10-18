"""Exact-birth post-natural native anchor; never part of the natural curve."""
import argparse, hashlib, importlib.util, json, pathlib, re, subprocess, time
REPO = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('births', REPO/'scripts/extensions/theme-process-births.py')
api = importlib.util.module_from_spec(spec); spec.loader.exec_module(api)
def now(): return round(time.time()*1000)
def read(p): return json.loads(p.read_text())
def save(p,v): p.write_text(json.dumps(v,indent=2)+'\n')
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
    parser=argparse.ArgumentParser();parser.add_argument('--arm-root',required=True);parser.add_argument('--label',required=True);a=parser.parse_args()
    root=pathlib.Path(a.arm_root);assert root.is_absolute() and re.fullmatch('[a-z0-9-]+',a.label)
    ready=read(root/'posthoc-ready.json');resultfile=root/'run/warm-recovery/result.json';assert sha(resultfile)==ready['naturalResultSha256']
    binding=read(root/'binding.json');identities=binding['identities'];phasefile=root/'run/warm-recovery/phase.json'
    assert read(phasefile)['name']=='posthoc-diagnostic-hold'
    out=root/'posthoc-native'/a.label;out.mkdir(parents=True,exist_ok=False)
    def verify():
        live={k:api.process_identity(v['pid']) for k,v in identities.items()}
        assert all(live[k] and live[k]['birthKey']==v['birthKey'] and live[k]['status']!=5 for k,v in identities.items()),'PID identity changed'
        return live
    before=verify();at=now();commands=[]
    for name,cmd in [('rss',['/bin/ps','-p',','.join(str(v['pid']) for v in identities.values()),'-o','pid=,stat=,rss=,time=']),('heap',['/usr/bin/heap','-s','--noContent','--quiet',str(identities['renderer']['pid'])]),('vmmap',['/usr/bin/vmmap','-summary',str(identities['renderer']['pid'])])]:
        started=now();p=subprocess.run(cmd,capture_output=True,text=True,timeout=35)
        (out/(name+'.txt')).write_text(re.sub(r'0x[0-9a-f]+','[address]',p.stdout,flags=re.I));(out/(name+'-stderr.txt')).write_text(p.stderr)
        commands.append({'name':name,'command':cmd,'at':started,'endedAt':now(),'exitCode':p.returncode,'rawStdoutSha256':hashlib.sha256(p.stdout.encode()).hexdigest()})
    after=verify();births=read(root/'births/process-births.json')
    owned=[p for p in births['processes'].values() if not p['preexisting'] and any(x.get('valid') and x['fields'].get('LSDisplayName','').startswith(binding['manifest']['productName']) for x in p['ls'])]
    save(out/'result.json',{'at':at,'endedAt':now(),'label':a.label,'bindingSha256':sha(root/'binding.json'),'naturalResultSha256':ready['naturalResultSha256'],'identitiesBefore':before,'identitiesAfter':after,'ownedProcesses':owned,'phase':read(phasefile),'commands':commands,'scope':'Post-natural native query; read-only but diagnostic disturbance. GPU RSS is not VRAM; no host malloc captured. Inspector/snapshot separate boundaries required.'})
    assert all(c['exitCode']==0 for c in commands)
    print(out,flush=True)
if __name__=='__main__': main()
