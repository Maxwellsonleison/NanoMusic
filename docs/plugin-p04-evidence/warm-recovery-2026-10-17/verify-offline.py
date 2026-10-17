"""Independent Python arithmetic and falsified-sample rejection checks."""
import copy, gzip, json, math, pathlib, re, statistics, subprocess, tempfile

HERE=pathlib.Path(__file__).resolve().parent
def j(p):
    if p.exists():return json.loads(p.read_text())
    return json.loads(gzip.decompress(p.with_suffix(p.suffix+'.gz').read_bytes()))
def units(t):
    m=re.fullmatch(r'(\d+(?:\.\d+)?)([KMGTB]?)',t);assert m
    return float(m[1])*{'':1,'B':1,'K':1024,'M':1048576,'G':1073741824,'T':1099511627776}[m[2]]
def same(a,b):assert math.isclose(a,b,rel_tol=0,abs_tol=.00001),(a,b)

verified=0
for name,paths in [('noAX',{'A':HERE/'valid-pair/A','B':HERE/'valid-pair/B'}),('withAX',{'A':HERE/'valid-pair/A','B':HERE/'B-with-AX'})]:
    data=json.loads(gzip.decompress((HERE/('paired-'+name+'-analysis.json.gz')).read_bytes()));own={}
    for arm,root in paths.items():
        state=j(root/'run/warm-recovery/result.json');rows=j(root/'strict-rss.json');probes=j(root/'probe-windows.json');bind=j(root/'binding.json');eligible=[]
        phases={(p['name'],p['at']):p for p in state['phases']}
        for r in rows:
            a,z=r['phaseBefore'],r['phaseAfter']
            if not a or not z or not r['phaseStable'] or (a['name'],a['at'])!=(z['name'],z['at']):continue
            p=phases.get((a['name'],a['at']))
            if not p or not p.get('endedAt') or not p['at']<=r['at']<=r['endedAt']<=p['endedAt']:continue
            if not all(r['roles'][role]['identityValid'] and r['roles'][role]['birthKey']==ident['birthKey'] and r['roles'][role]['rssKiB']>0 for role,ident in bind['identities'].items()):continue
            eligible.append(r)
        quiet=[r for r in eligible if not any(r['at']<=p['endedAt'] and r['endedAt']>=p['at']for p in probes)]
        assert len(eligible)==data['arms'][arm]['strictRows']['eligible'];assert len(quiet)==data['arms'][arm]['strictRows']['quiet']
        points={}
        for point in data['arms'][arm]['native']:
            label=point['label'];h=(root/'native'/label/'heap.txt').read_text();v=(root/'native'/label/'vmmap.txt').read_text()
            total=re.search(r'All zones: (\d+) nodes \((\d+) bytes\)',h);assert total
            sizes=re.search(r'^All zones: \d+ nodes malloced - Sizes: (.*)$',h,re.M);block=re.search(r'(?<![\d.])16KB\[(\d+)\]',sizes[1]);assert block
            zone=next(s for s in v.splitlines()if s.startswith('WebKit Malloc_[address] ')).split('] ',1)[1].split()
            non=re.search(r'^\s*(\d+)\s+(\d+)\s+[\d.]+\s+non-object\s*$',h,re.M);assert non
            m={'nonObjectBytes':int(non[2]),'allocatorFragmentBytes':units(zone[6]),'mallocNodes':int(total[1]),'mallocBytes':int(total[2]),'sixteenKiBBlocks':int(block[1]),'allocatorResidentBytes':units(zone[1]),'allocatorAllocatedBytes':units(zone[5])}
            for k,value in m.items():same(value,point[k])
            nearby=[r for r in quiet if point['at']-2000<=r['endedAt']<=point['at']]
            for role in ['host','renderer','gpu']:
                value=statistics.median(r['roles'][role]['rssKiB']/1024 for r in nearby);same(value,point['rssBeforeProbe'][role]['medianMiB']);m[role+'RssBytes']=value*1048576
            points[label]=m;verified+=1
        own[arm]={label:{k:v-points['warm'][k]for k,v in m.items()}for label,m in points.items()}
    for p in data['differences']:
        for k,v in own['A'][p['label']].items():same(own['B'][p['label']][k]-v,p['deltaBMinusDeltaA'][k])

# Materialize an independent replay; mutate only synthetic copies.
done=subprocess.run(['python3',str(HERE/'replay.py')],capture_output=True,text=True,check=True)
temp=pathlib.Path(json.loads(done.stdout)['temporaryRoot']);root=temp/'primary';path=root/'A/strict-rss.json';rows=json.loads(path.read_text());before=json.loads((temp/'primary-analysis.json').read_text())
probe=j(HERE/'valid-pair/A/probe-windows.json')[0];base=next(r for r in rows if r['phaseStable'] and probe['at']-2000<=r['endedAt']<probe['at']);poison=[]
for kind in ['birth','phase-after','cross-boundary']:
    x=copy.deepcopy(base)
    for role in x['roles']:x['roles'][role]['rssKiB']=999999999
    if kind=='birth':x['roles']['renderer']['birthKey']='same-pid-different-birth'
    elif kind=='phase-after':x['phaseAfter']['at']+=1
    else:x['endedAt']=probe['at']+10000
    poison.append(x)
path.write_text(json.dumps(rows+poison));target=temp/'poison-analysis.json'
subprocess.run(['node',str(temp/'analysis.mjs'),str(root),str(target)],capture_output=True,check=True)
after=json.loads(target.read_text());assert after['arms']['A']['native']==before['arms']['A']['native'];assert after['arms']['A']['strictRows']['rejected']==before['arms']['A']['strictRows']['rejected']+3
print(json.dumps({'status':'independent arithmetic and strict sampling checks pass','nativePointsVerified':verified,'syntheticRejectedCases':['PID birth reuse','forged phaseStable with changed phaseAfter','phase-crossing query row'],'bothConditionReplaysMatch':True,'rawInputsUntouched':True},indent=2))
