"""Sequential same-product A/B diagnostic. No build during either arm."""
import argparse, concurrent.futures, hashlib, importlib.util, json, os, pathlib, re, subprocess, time

REPO = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('births', REPO/'scripts/extensions/theme-process-births.py')
api = importlib.util.module_from_spec(spec); spec.loader.exec_module(api)


def read(p):
    try: return json.loads(p.read_text())
    except (FileNotFoundError, json.JSONDecodeError): return None


def save(p, value):
    tmp = p.with_suffix(p.suffix+'.partial'); tmp.write_text(json.dumps(value, indent=2)+'\n'); tmp.replace(p)


def now(): return round(time.time()*1000)


def sha(p):
    h = hashlib.sha256()
    with p.open('rb') as f:
        for chunk in iter(lambda: f.read(4194304), b''): h.update(chunk)
    return h.hexdigest()


def phase_key(p): return (p or {}).get('name'), (p or {}).get('at')


def run_arm(m, root, source):
    posthoc = m.get("posthocDiagnosticHold", False)
    root.mkdir(); births = root/'births'; run = root/'run'; run.mkdir()
    assert sha(pathlib.Path(m['binary'])) == m['binarySha256']
    locked = re.search(r'"IOConsoleLocked"\s*=\s*Yes', subprocess.check_output(['/usr/sbin/ioreg','-n','Root','-d','1'], text=True)) is not None
    save(root/'console-preflight.json', {'at':now(),'locked':locked}); assert not locked, 'Console locked before arm'
    birth_log = (root/'birth-observer-console.txt').open('w')
    observer = subprocess.Popen(['python3',str(REPO/'scripts/extensions/theme-process-births.py'),'--output',str(births),'--duration-ms','4000000' if posthoc else '1000000'], stdout=birth_log, stderr=subprocess.STDOUT)
    while not read(births/'process-births.json'):
        assert observer.poll() is None; time.sleep(.1)
    env = os.environ.copy()
    removed = {k:env.pop(k) for k in list(env) if 'MallocStackLogging' in k}
    env['NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT'] = str(run)
    log = (root/'host-console.txt').open('w')
    child = subprocess.Popen([m['binary']], cwd=REPO, env=env, stdout=log, stderr=subprocess.STDOUT)
    awake = subprocess.Popen(['/usr/bin/caffeinate','-d','-i','-u','-w',str(child.pid)])
    host = api.process_identity(child.pid); identities = None; binding = None
    rows = []; probes = []; futures = {}; scheduled = set(); errors = []; result = None
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    phase_file = run/'warm-recovery/phase.json'
    schedule = {'warm-checkpoint':[(0,'warm')], 'recovery-1':[(10000,'r1-10'),(60000,'r1-60')],
                'recovery-checkpoint-1':[(0,'r1-120')], 'recovery-2':[(10000,'r2-10'),(60000,'r2-60')],
                'recovery-checkpoint-2':[(0,'r2-120')]}

    def valid(p):
        live = api.process_identity(p['pid'])
        return bool(live and live['birthKey']==p['birthKey'] and live['status']!=5)

    def capture(label, phase, offset):
        destination = root/'native'/label; destination.mkdir(parents=True)
        assert all(valid(p) for p in identities.values())
        before = read(phase_file); started = now(); commands = []
        for name, cmd in [('heap',['/usr/bin/heap','-s','--noContent','--quiet',str(identities['renderer']['pid'])]),
                          ('vmmap',['/usr/bin/vmmap','-summary',str(identities['renderer']['pid'])])]:
            at = now()
            try:
                p = subprocess.run(cmd,capture_output=True,text=True,timeout=25); code=p.returncode; stdout=p.stdout; stderr=p.stderr
            except subprocess.TimeoutExpired as e:
                code='timeout'; stdout=''; stderr=str(e)
            rawsha=hashlib.sha256(stdout.encode()).hexdigest()
            # Native addresses are unnecessary for this allocation/residency question.
            text=re.sub(r'0x[0-9a-f]+','[address]',stdout,flags=re.I)
            (destination/(name+'.txt')).write_text(text); (destination/(name+'-stderr.txt')).write_text(stderr)
            commands.append({'name':name,'command':cmd,'at':at,'endedAt':now(),'exitCode':code,'rawStdoutSha256':rawsha})
        after=read(phase_file)
        r={'label':label,'requestedPhase':phase,'offsetMs':offset,'at':started,'endedAt':now(),
           'delayFromRequestedMs':started-phase['at']-offset,'phaseBefore':before,'phaseAfter':after,
           'phaseStable':phase_key(phase)==phase_key(before)==phase_key(after),
           'identitiesStillMatch':all(valid(p) for p in identities.values()),'commands':commands,
           'scope':'Read-only native queries may pause/touch process; not quiet natural or performance samples; no Inspector/GC/pressure'}
        save(destination/'result.json',r); return r

    try:
        deadline=time.monotonic()+1000
        while not result:
            assert child.poll() is None, 'App exited before QA result'
            assert observer.poll() is None, 'Birth observer stopped'
            assert time.monotonic()<deadline, 'QA deadline'
            b=read(births/'process-births.json')
            if not identities:
                owned=[]
                for p in b['processes'].values():
                    if not p['preexisting'] and valid(p) and any(x.get('valid') and x['fields'].get('LSDisplayName','').startswith(m['productName']) for x in p['ls']): owned.append(p)
                page=[p for p in owned if 'WebContent' in p['executable']]; gpu=[p for p in owned if '.GPU' in p['executable']]
                if len(page)==len(gpu)==1:
                    identities={'host':host,'renderer':page[0],'gpu':gpu[0]}
                    binding={'sourceCommit':source,'manifest':m,'ownedAtBinding':owned,'identities':identities,'at':now(),'stackLoggingEnvironmentRemoved':list(removed),'stackLoggingEnabled':False,'inspectorOpened':False}
                    save(root/'binding.json',binding); print('BOUND',m['arm'],{k:v['pid']for k,v in identities.items()},flush=True)
            phase=read(phase_file)
            if identities:
                before=now(); pre={k:api.process_identity(p['pid'])for k,p in identities.items()}
                p=subprocess.run(['/bin/ps','-p',','.join(str(p['pid'])for p in identities.values()),'-o','pid=,stat=,rss=,time='],capture_output=True,text=True)
                after_phase=read(phase_file); post={k:api.process_identity(p['pid'])for k,p in identities.items()}
                values={}
                for line in p.stdout.splitlines():
                    v=line.split()
                    if len(v)==4:values[int(v[0])]={'stat':v[1],'rssKiB':int(v[2]),'cpuTime':v[3]}
                roles={}
                for role,ident in identities.items():
                    a,z=pre[role],post[role];ok=bool(a and z and a['birthKey']==z['birthKey']==ident['birthKey'] and ident['pid']in values and not values[ident['pid']]['stat'].startswith('Z'))
                    roles[role]={'pid':ident['pid'],'birthKey':ident['birthKey'],'identityValid':ok,**values.get(ident['pid'],{})}
                rows.append({'at':before,'endedAt':now(),'phaseBefore':phase,'phaseAfter':after_phase,'phaseStable':bool(phase and phase_key(phase)==phase_key(after_phase)),'roles':roles})
                if phase:
                    for offset,label in schedule.get(phase['name'],[]):
                        if label not in scheduled and now()>=phase['at']+offset:
                            scheduled.add(label);futures[label]=pool.submit(capture,label,phase,offset)
            for label,f in list(futures.items()):
                if f.done():
                    probes.append(f.result());del futures[label];save(root/'probe-windows.json',probes);print('PROBE',m['arm'],label,probes[-1]['endedAt']-probes[-1]['at'],flush=True)
            result=read(run/'warm-recovery/result.json')
            if len(rows)%5==0:save(root/'strict-rss.json',rows)
            time.sleep(.2)
        for f in futures.values():probes.append(f.result())
        futures.clear();save(root/'probe-windows.json',probes)
        assert result['status'].startswith('completed bounded') and not result['errors'], result.get('errors')
        assert len(probes)==7 and all(p['phaseStable'] and p['identitiesStillMatch'] and p['delayFromRequestedMs']<2000 and all(c['exitCode']==0 for c in p['commands']) for p in probes), 'Missing, late or crossing native checkpoint'
        assert identities, 'No exact page/GPU binding'
        print('ARM_COMPLETE',m['arm'],result['timelineEndedAt']-result['timelineStartedAt'],flush=True)
        save(root/'strict-rss.json', rows)
        if posthoc:
            save(root/'posthoc-ready.json', {'at':now(), 'naturalResultSha256':sha(run/'warm-recovery/result.json'), 'naturalRows':len(rows), 'scope':'Natural sampler stopped; Inspector/AX permitted only from here. Finish marker from operator, controlled SIGTERM exit.'})
            deadline=time.monotonic()+1800
            while not (root/'posthoc-finish.json').exists():
                assert child.poll() is None and observer.poll() is None, 'App/observer exited in diagnostic hold'
                assert time.monotonic()<deadline, 'Posthoc diagnostic hold deadline'
                time.sleep(.25)
            save(root/'posthoc-ended.json', {'at':now(), 'finishMarker':read(root/'posthoc-finish.json')})
    except Exception as e:
        errors.append(repr(e)); save(root/'runner-error.json',{'at':now(),'errors':errors}); raise
    finally:
        pool.shutdown(wait=True);save(root/'strict-rss.json',rows)
        if child.poll() is None:child.terminate()
        try:child.wait(timeout=15)
        except subprocess.TimeoutExpired:child.kill();child.wait();errors.append('Host required kill')
        awake.terminate();awake.wait();time.sleep(2)
        latest_births=read(births/'process-births.json') or {'processes':{}}
        allowned=[p for p in latest_births['processes'].values() if not p['preexisting'] and any(x.get('valid') and x['fields'].get('LSDisplayName','').startswith(m['productName']) for x in p['ls'])]
        remaining=[{'pid':p['pid'],'birthKey':p['birthKey']}for p in allowned if valid(p)]
        save(births/'stop.json',{});observer.wait(timeout=10);birth_log.close();log.close()
        save(root/'cleanup.json',{'hostPid':child.pid,'hostExited':child.poll()is not None,'ownedProcessesChecked':[{'pid':p['pid'],'birthKey':p['birthKey']}for p in allowned],'remainingBoundProcesses':remaining,'birthObserverExited':observer.poll()is not None,'awakeStopped':awake.poll()is not None,'rawAndQaStoreRetained':True,'ordinaryStoreTouched':False,'errors':errors})
    return {'arm':m['arm'],'result':result['status'],'cleanup':read(root/'cleanup.json')}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--prepared',required=True);parser.add_argument('--output',required=True);args=parser.parse_args()
    prepared=pathlib.Path(args.prepared);output=pathlib.Path(args.output);assert prepared.is_absolute()and output.is_absolute();output.mkdir()
    pair=read(prepared/'pair-manifest.json');assert len(pair['arms'])==2
    source=subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip();assert source==pair['sourceCommit'],'Do not change candidate after build'
    results=[]
    for manifest in pair['arms']:results.append(run_arm(manifest,output/manifest['arm'],source))
    save(output/'pair-result.json',{'at':now(),'sourceCommit':source,'arms':results,'scope':'Validity only; allocation/residency analysis remains separate','thresholdsChanged':False})


if __name__=='__main__': main()
