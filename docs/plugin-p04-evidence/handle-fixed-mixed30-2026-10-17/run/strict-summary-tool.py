# Offline interpretation only; no process interaction or numerical acceptance gate.
import pathlib,json,statistics,sys,bisect
r=pathlib.Path(sys.argv[1]);j=lambda p:json.loads((r/p).read_text());s=j('native-coexistence/soak.json');m=j('coalition-process-samples.json');h=j('host-process-samples.json');o=j('native-observations/observations.json');assert s.get('endedAt') and len(s['recovery'])==4
first=m['samples'][0];ids={x['kind']:x['pid'] for x in first['processes']};assert len(first['processes'])==3 and ids['renderer']==o['rendererPid'] and ids['host']==m['hostPid']
extra={};bound=[]
for p in m['samples']:
 rows=[]
 for kind,pid in ids.items():
  matches=[x for x in p['processes'] if x['kind']==kind and x['pid']==pid]
  assert len(matches)==1,('Bound PID absent or duplicated',p['at'],kind)
  x=matches[0];v=next(v for v in m['verifications'] if v['at']==x['verifiedAt']);assert v['host']['pid']==m['hostPid'] and v['host']['coalitionId']==x['coalitionId'];assert any(y['pid']==x['pid'] and y['kind']==kind and y['coalitionId']==x['coalitionId'] for y in v['members']);assert 0<=p['at']-x['verifiedAt']<=32000;rows.append(x)
 for x in p['processes']:
  if x['pid'] not in ids.values():
   v=extra.setdefault(x['pid'],{'pid':x['pid'],'kind':x['kind'],'firstAt':p['at'],'lastAt':p['at'],'samples':0});v['lastAt']=p['at'];v['samples']+=1
 bound.append({'at':p['at'],'processes':rows})
originalSamples=m['samples'];m['samples']=bound
ht=[x['at'] for x in h];accepted=[];rejected=[]
for p in m['samples']:
 if not s['startedAt']<=p['at']<=s['recovery'][-1]['at']:continue
 i=bisect.bisect_left(ht,p['at']);a=h[i-1] if i else None;b=h[i] if i<len(h) else None
 # Keep only scalar RSS surrounded by unchanged stable host phase markers.
 ok=a and b and all(x.get('phaseStable') for x in [a,b]) and a['phase']==b['phase'] and a['phaseAt']==b['phaseAt'] and a['pid']==b['pid']==m['hostPid'] and a['at']<=p['at']<=b['at'] and b['at']-a['at']<=3000
 (accepted if ok else rejected).append(p)
def describe(points,kind):
 a=[{'at':p['at'],'elapsedMs':p['at']-s['startedAt'],'rssMiB':next(x['rssKiB']/1024 for x in p['processes'] if x['kind']==kind)} for p in points]
 return {'points':len(a),'first':a[0] if a else None,'last':a[-1] if a else None,'minMiB':min(x['rssMiB'] for x in a) if a else None,'maxMiB':max(x['rssMiB'] for x in a) if a else None,'deltaMiB':a[-1]['rssMiB']-a[0]['rssMiB'] if a else None}
natural=[p for p in accepted if p['at']<=s['endedAt']];recovery=[p for p in accepted if s['afterRelease']['at']<=p['at']<=s['recovery'][-1]['at']]
out={'method':'Independent offline strict subset: same verified PIDs/coalition; native sample times inside actual natural/recovery boundaries; adjacent stable, identical phase markers bracketing each process sample within3s. Reject boundary/ambiguous markers. Sequential OS reads are not atomic. Supplemental diagnostic, not a new performance protocol or gate.','ids':ids,'unattributedAdditionalPids':list(extra.values()),'additionalPidLimit':'Same coalition alone does not establish page/app ownership. Added PIDs not mixed into primary-page or initial-GPU series; cannot claim all application auxiliary services are accounted for. Initial GPU is launch-correlated, exact per-page GPU attribution unavailable.','monitorErrors':m['errors'],'observerErrors':o['errors'],'naturalDurationMs':s['elapsedMs'],'wallDurationMs':s['wallElapsedMs'],'recoveryDurationMs':s['recovery'][-1]['elapsedMs'],'acceptedPoints':len(accepted),'rejectedPoints':len(rejected),'groups':{k:{'natural':describe(natural,k),'recovery':describe(recovery,k)} for k in ids},'weakDisposedSessionsAtRecovery':[p['resources']['weakLiveDisposedSessions'] for p in s['recovery']],'nonzeroRetiredCanvasesAtRecovery':[p['resources']['nonzeroRetiredEffectCanvases'] for p in s['recovery']],'naturalHeapInspections':len(o['samples']),'passiveGcEvents':len(o['gcEvents']),'thresholdsChanged':False,'rssGateScope':'Only original four-round Rust/UI host gate; no renderer/GPU/long-window gate','cachePayload':'Native cache wrapper self-bytes exclude image/media payload; assetBytes is live plugin-session data, not WebKit total cache. VM rows and post-natural native heap constrain some residency only; global decoded cache payload/eviction not proven.'}
(r/'strict-memory-summary.json').write_text(json.dumps(out,indent=2)+'\n');print(json.dumps(out,indent=2))
