"""Independent native totals, process/phase filtering, and snapshot graph checks."""
import copy,gzip,hashlib,json,math,pathlib,re,statistics,subprocess
HERE=pathlib.Path(__file__).resolve().parent
def j(p):
 if p.exists():return json.loads(p.read_text())
 return json.loads(gzip.decompress(p.with_suffix(p.suffix+'.gz').read_bytes()))
def units(t):
 m=re.fullmatch(r'(\d+(?:\.\d+)?)([KMGTB]?)',t);assert m
 return float(m[1])*{'':1,'B':1,'K':1024,'M':1048576,'G':1073741824,'T':1099511627776}[m[2]]
def same(a,b):assert math.isclose(a,b,rel_tol=0,abs_tol=.00001),(a,b)
def native(root,label,post=False):
 d=root/('posthoc-native'if post else'native')/label;h=(d/'heap.txt').read_text();v=(d/'vmmap.txt').read_text();t=re.search(r'All zones: (\d+) nodes \((\d+) bytes\)',h);assert t
 z=next(s for s in v.splitlines()if s.startswith('WebKit Malloc_[address] ')).split('] ',1)[1].split();bins=re.search(r'^All zones: \d+ nodes malloced - Sizes: (.*)$',h,re.M);b=re.search(r'(?<![\d.])16KB\[(\d+)\]',bins[1]);assert b
 return dict(mallocNodes=int(t[1]),mallocBytes=int(t[2]),sixteenKiBBlocks=int(b[1]),allocatorAllocatedBytes=units(z[5]),allocatorResidentBytes=units(z[1]),allocatorFragmentBytes=units(z[6]))
data=j(HERE/'natural-analysis.json');post=j(HERE/'native-analysis.json');own={};checked=0
for arm in ['A','B']:
 root=HERE/'run'/arm;state=j(root/'run/warm-recovery/result.json');rows=j(root/'strict-rss.json');probes=j(root/'probe-windows.json');bind=j(root/'binding.json');phases={(p['name'],p['at']):p for p in state['phases']};eligible=[]
 for r in rows:
  a,z=r['phaseBefore'],r['phaseAfter']
  if not a or not z or not r['phaseStable']or(a['name'],a['at'])!=(z['name'],z['at']):continue
  p=phases.get((a['name'],a['at']))
  if not p or not p.get('endedAt')or not p['at']<=r['at']<=r['endedAt']<=p['endedAt']:continue
  if not all(r['roles'][k]['identityValid']and r['roles'][k]['birthKey']==ident['birthKey']and r['roles'][k]['rssKiB']>0 for k,ident in bind['identities'].items()):continue
  eligible.append(r)
 quiet=[r for r in eligible if not any(r['at']<=p['endedAt']and r['endedAt']>=p['at']for p in probes)];assert len(quiet)==data['arms'][arm]['strictRows']['quiet'];assert len(eligible)==data['arms'][arm]['strictRows']['eligible'];points={}
 for p in data['arms'][arm]['native']:
  m=native(root,p['label']);h=(root/'native'/p['label']/'heap.txt').read_text();non=re.search(r'^\s*(\d+)\s+(\d+)\s+[\d.]+\s+non-object\s*$',h,re.M);m['nonObjectBytes']=int(non[2]);near=[r for r in quiet if p['at']-2000<=r['endedAt']<=p['at']];assert len(near)>=2
  for k,v in m.items():same(v,p[k])
  for role in ['host','renderer','gpu']:
   v=statistics.median(r['roles'][role]['rssKiB']/1024 for r in near);same(v,p['rssBeforeProbe'][role]['medianMiB']);m[role+'RssBytes']=v*1048576
  points[p['label']]=m;checked+=1
 own[arm]={label:{k:v-points['warm'][k]for k,v in m.items()}for label,m in points.items()}
 for p in post['arms'][arm]['anchors']:
  for k,v in native(root,p['label'],True).items():same(v,p[k])
  checked+=1
 # Independent snapshot sums and unique QA object through reference properties.
 raw=gzip.decompress((HERE/arm/'snapshot-timeline.json.gz').read_bytes());timeline=json.loads(raw);records=[r for r in timeline['recording']['records']if r['type']=='timeline-record-type-heap-allocations'];assert len(records)==1 and len(timeline['recording']['records'])==1
 snap=json.loads(records[0]['snapshotStringData']);derived=j(HERE/(arm+'-heap-analysis.json'));assert hashlib.sha256(raw).hexdigest()==derived['inputSha256'];assert sum(snap['nodes'][i+1]for i in range(0,len(snap['nodes']),4))==derived['basic']['snapshotAccountedBytes']
 props={};adj={};sizes={snap['nodes'][i]:snap['nodes'][i+1]for i in range(0,len(snap['nodes']),4)}
 for i in range(0,len(snap['edges']),4):
  f,t,k,d=snap['edges'][i:i+4];adj.setdefault(f,[]).append(t)
  if snap['edgeTypes'][k]=='Property':props.setdefault(f,set()).add(snap['edgeNames'][d])
 qa=[n for n,p in props.items()if {'samples','phases','errors','arm','plan'}<=p];assert qa==[derived['qa'][0]['report']['snapshotNodeId']]
 def reach(cut=None):
  seen={0};q=[0]
  while q:
   for t in adj.get(q.pop(),[]):
    if t!=cut and t not in seen:seen.add(t);q.append(t)
  return seen
 reachable=reach();without=reach(qa[0]);dom=reachable-without
 assert sum(sizes[n]for n in dom)==derived['qa'][0]['report']['reportedDominatedBytes'];assert len(dom)==derived['qa'][0]['report']['reportedDominatedNodes'];assert len(sizes)-len(reachable)==derived['unreachableReportedNodes'];assert sum(sizes[n]for n in sizes if n not in reachable)==derived['unreachableReportedBytes']
for p in data['differences']:
 for k,v in own['A'][p['label']].items():same(own['B'][p['label']][k]-v,p['deltaBMinusDeltaA'][k])
replay=subprocess.run(['python3',str(HERE/'replay.py')],check=True,capture_output=True,text=True);temp=pathlib.Path(json.loads(replay.stdout)['temporaryRoot']);root=temp/'run';path=root/'A/strict-rss.json';rows=j(path);before=j(temp/'natural-analysis.json');p=j(HERE/'run/A/probe-windows.json')[0];base=next(r for r in rows if r['phaseStable']and p['at']-2000<=r['endedAt']<p['at']);bad=[]
for kind in ['birth','phase-after','cross-boundary']:
 r=copy.deepcopy(base)
 for role in r['roles']:r['roles'][role]['rssKiB']=999999999
 if kind=='birth':r['roles']['renderer']['birthKey']='reused-pid-other-birth'
 elif kind=='phase-after':r['phaseAfter']['at']+=1
 else:r['endedAt']=p['at']+10000
 bad.append(r)
path.write_text(json.dumps(rows+bad));target=temp/'poison.json';subprocess.run(['node',str(temp/'natural-analysis.mjs'),str(root),str(target)],capture_output=True,check=True);after=j(target);assert after['arms']['A']['native']==before['arms']['A']['native'];assert after['arms']['A']['strictRows']['rejected']==before['arms']['A']['strictRows']['rejected']+3
print(json.dumps({'status':'Independent totals, strict filtering, double differences and QA cut-root test pass','nativePointsVerified':checked,'snapshotTotalsVerified':2,'qaExclusiveBytesVerifiedByIndependentCutRoot':True,'syntheticRejected':['PID birth reuse','forged phaseAfter','cross-boundary row'],'replayExact':True,'inputsUntouched':True},indent=2))
