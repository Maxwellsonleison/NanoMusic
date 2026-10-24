import json, hashlib, sys
from pathlib import Path
from collections import Counter
candidate, reference, output = map(Path, sys.argv[1:])
assert json.loads((candidate/'run-manifest.json').read_text())['productCommit'].startswith('a4eb640')
assert json.loads((reference/'run-manifest.json').read_text())['productCommit']=='68349d0'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
ids=sorted(p.name for p in reference.iterdir() if p.is_dir() and p.name.isdigit() and (p/'batch1_report.json').exists())
assert len(ids)==69, len(ids)
entries=[]
missing=[]
for sid in ids:
    cp=candidate/sid/'batch1_report.json'; rp=reference/sid/'batch1_report.json'
    if not cp.exists(): missing.append(sid); continue
    a,b=json.loads(cp.read_text()),json.loads(rp.read_text())
    aa,bb=a['acceptance'],b['acceptance']
    assert a.get('captureInitializationClock') == b.get('captureInitializationClock') == '2024-01-02T04:00:00.000Z', sid
    keys=['captureSize','captureWallClock','captureSceneTime','simulationWarmupSeconds','temporalHistoryPrerollFrames','audioFixture','pointerFixture','puppetPlaybackMode','effectiveUserPropertyValues','requestedUserPropertyOverrides','captureInitializationClock']
    images=[]
    for t in [0,1,5,10]:
        ac=candidate/sid/f'batch1_t{t}_graph.png';bc=reference/sid/f'batch1_t{t}_graph.png'
        images.append(dict(timeSeconds=t,candidateSha256=sha(ac) if ac.exists() else None,referenceSha256=sha(bc),exactMatch=ac.exists() and sha(ac)==sha(bc)))
    extra=[]
    for bc in sorted((reference/sid).glob('*.png')):
        ac=candidate/sid/bc.name
        extra.append(dict(file=bc.name,candidateSha256=sha(ac) if ac.exists() else None,referenceSha256=sha(bc),exactMatch=ac.exists() and sha(ac)==sha(bc)))
    entries.append(dict(allPngs=extra,sceneId=sid,compatibilityStatus=aa['compatibilityStatus'],compatibilityReasons=aa['compatibilityReasons'],backendAccepted=a['backend']['accepted'],sameCompatibility=all(aa[k]==bb[k] for k in ['compatibilityStatus','compatibilityReasons','backendAccepted','unresolvedDiagnostics']),samePreparedResourceIdentity=a['candidateResources']==b['candidateResources'],sameInputs=all(a.get(k)==b.get(k) for k in keys),sameResourceAvailabilityFailures=a['backend']['resourceAvailabilityFailures']==b['backend']['resourceAvailabilityFailures'],candidateResourceAvailabilityFailures=a['backend']['resourceAvailabilityFailures'],candidateReportSha256=sha(cp),referenceReportSha256=sha(rp),images=images))
result=dict(scope='Local NanoMusic WKWebView regression with initialization pinned before load; NOT Wallpaper Engine native truth or all-scenes-compatible verdict',productCommit='a4eb640',referenceProductCommit='68349d0',candidateRoot=str(candidate),referenceRoot=str(reference),scenes=len(entries),frames=sum(len(e['images']) for e in entries),exactMatches=sum(i['exactMatch'] for e in entries for i in e['images']),compatibilityCounts=dict(Counter(e['compatibilityStatus'] for e in entries)),missingSceneIds=missing,entries=entries)
result['allPngCount']=sum(len(e['allPngs']) for e in entries)
result['allPngExactMatches']=sum(i['exactMatch'] for e in entries for i in e['allPngs'])
result['regressionStatus']='exact within local reference scope' if not missing and all(e['sameInputs'] and e['sameCompatibility'] and e['samePreparedResourceIdentity'] and e['sameResourceAvailabilityFailures'] and all(i['exactMatch'] for i in e['allPngs']) for e in entries) else 'incomplete or differences require review'
output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({k:v for k,v in result.items() if k!='entries'},ensure_ascii=False,indent=2))
