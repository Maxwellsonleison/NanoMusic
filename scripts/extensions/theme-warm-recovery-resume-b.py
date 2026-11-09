"""Reuse completed A; resume identical B binary with fresh, reversible QA state.

No automatic retry. Invoke only after resolving the visible-window condition.
Only this manifest's isolated com.nanomusic.p4warm.b* namespace is touched;
failed state is restored to its original paths even if the new run fails.
"""
import argparse, hashlib, importlib.util, json, pathlib, subprocess, time

REPO = pathlib.Path(__file__).resolve().parents[2]


def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(4194304),b''):h.update(b)
    return h.hexdigest()


def inventory(root):
    assert not root.is_symlink(), root
    rows=[]
    for p in sorted(root.rglob('*')):
        assert not p.is_symlink(), p
        if p.is_file():rows.append({'path':str(p.relative_to(root)),'bytes':p.stat().st_size,'sha256':digest(p)})
    return rows


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--prepared',required=True);parser.add_argument('--completed-a',required=True);parser.add_argument('--output',required=True);args=parser.parse_args()
    prepared=pathlib.Path(args.prepared);old=pathlib.Path(args.completed_a);out=pathlib.Path(args.output)
    assert all(p.is_absolute() for p in [prepared,old,out]);out.mkdir()
    assert out.stat().st_dev==(pathlib.Path.home()/'Library').stat().st_dev, 'Same-volume reversible rename required'
    pair=json.loads((prepared/'pair-manifest.json').read_text());b=next(a for a in pair['arms']if a['arm']=='B')
    assert b['identifier'].startswith('com.nanomusic.p4warm.br')
    for row in pair['sources']+pair['dependencies']:assert digest(REPO/row['path'])==row['sha256'],row['path']
    a=json.loads((old/'A/run/warm-recovery/result.json').read_text());assert a['status'].startswith('completed bounded') and not a['errors']
    assert json.loads((old/'A/binding.json').read_text())['sourceCommit']==pair['sourceCommit']
    spec=importlib.util.spec_from_file_location('runner',REPO/'scripts/extensions/theme-warm-recovery-run.py');runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)
    # No running instance may be reset, including one manually reopened later.
    ps=subprocess.check_output(['/bin/ps','-axo','pid=,comm='],text=True)
    for line in ps.splitlines():
        fields=line.strip().split(None,1)
        if len(fields)==2 and fields[1].endswith('/nanomusic'):
            actual=runner.api.process_identity(int(fields[0]));assert not actual or actual['executable']!=b['binary'],'Candidate B still running'
    record={'startedAt':round(time.time()*1000),'candidateBuildCommit':pair['sourceCommit'],'currentEvidenceHead':subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip(),'wrapperSha256':digest(pathlib.Path(__file__)),'binarySha256':b['binarySha256'],'reusedA':str(old/'A'),'sourceAndDependencyHashesMatch':True,'mutationScope':'Only closed isolated B QA namespace temporarily held; no raw deletion, no natural-window cache reset or ordinary app state','paths':[]}
    def save(): (out/'resume-state.json').write_text(json.dumps(record,indent=2)+'\n')
    save()
    try:
        for sub in ['Application Support','Caches','WebKit','HTTPStorages']:
            source=pathlib.Path.home()/'Library'/sub/b['identifier']
            if not source.exists():continue
            held=source.with_name(source.name+'.p4-held-'+str(record['startedAt']))
            assert not held.exists();rows=inventory(source)
            row={'original':str(source),'held':str(held),'category':sub,'files':rows,'moved':False,'restored':False};record['paths'].append(row);save()
            source.rename(held);row['moved']=True;save()
        record['runResult']=runner.run_arm(b,out/'B',pair['sourceCommit'])
    finally:
        cleanup_path=out/'B/cleanup.json'
        if cleanup_path.exists():
            cleanup=json.loads(cleanup_path.read_text())
            remaining=cleanup.get('remainingBoundProcesses',[])
            deadline=time.monotonic()+10
            while remaining and time.monotonic()<deadline:
                remaining=[p for p in remaining if (live:=runner.api.process_identity(p['pid'])) and live['birthKey']==p['birthKey'] and live['status']!=5]
                if remaining:time.sleep(.2)
            if remaining:
                record['restoreDeferredForLiveOwnedProcesses']=remaining;save()
                raise RuntimeError('Owned WebKit still alive; old QA state held safely, do not restore into live namespace')
        completed=out/'completed-qa-store';completed.mkdir(exist_ok=True)
        for row in reversed(record['paths']):
            if not row['moved']:continue
            source=pathlib.Path(row['original']);held=pathlib.Path(row['held'])
            if source.exists():
                target=completed/row['category'];assert not target.exists();source.rename(target)
                row['completedStore']=str(target);row['completedFiles']=inventory(target)
            held.rename(source);assert inventory(source)==row['files'];row['restored']=True;save()
        record['endedAt']=round(time.time()*1000);save()


if __name__=='__main__':main()
