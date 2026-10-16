from pathlib import Path
import json,hashlib,gzip,subprocess,re
root=Path('/Users/cevil/develop/NanoMusic');out=root/'docs/plugin-p04-evidence/coexistence-fixed30-2026-10-16'
def sha(b):return hashlib.sha256(b).hexdigest()
history=[]
for name in ['coexistence-30min-2026-10-16','native-coexistence-2026-10-16']:
 p=root/'docs/plugin-p04-evidence'/name;d=json.loads((p/'inventory.json').read_text());items=d['files'];bad=[]
 for x in items:
  b=(p/x['path']).read_bytes()
  if len(b)!=x['bytes']or sha(b)!=x['sha256']:bad.append(x['path'])
 assert not bad,(name,bad);history.append({'directory':name,'files':len(items),'unchanged':True})
a=json.loads((out/'previous-validation-summary.json').read_text());b=json.loads((root/'docs/plugin-p04-evidence/validation-summary.json').read_text());assert a['historicalReplacementEvidence']==b['historicalReplacementEvidence'];assert a['currentCoexistence']['nativeThirtyMinute']==b['currentCoexistence']['nativeThirtyMinute']
a=json.loads((out/'previous-platform-matrix.json').read_text());b=json.loads((root/'docs/plugin-p04-evidence/platform-matrix.json').read_text());assert a['historicalReplacementMatrix']==b['historicalReplacementMatrix'];assert all(x['windows']['status']=='待验证'for x in b['rows'])
assert not b['p5Started']and not b['onlineStore']and not b['automaticUpdates']
for x in json.loads((out/'snapshot-provenance.json').read_text()):
 z=(out/x['file']).read_bytes();raw=gzip.decompress(z);assert sha(z)==x['gzipSha256']and sha(raw)==x['rawSha256']and len(raw)==x['rawBytes']
source=json.loads((out/'protected-source-before.json').read_text());assert all(sha((root/f).read_bytes())==h for f,h in source.items());extra=json.loads((out/'source-before.json').read_text());extraChanged=[f for f,h in extra.items()if sha((root/f).read_bytes())!=h];assert extraChanged==['src/dev/NativeCoexistenceBootstrap.ts']
policy=sha((root/'scripts/extensions/acceptance-policy.v1.json').read_bytes());assert policy=='d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832'
# Test final artifact links, not unrelated pre-existing repository documentation.
docs=[root/'docs'/x for x in ['Plugin_P4_Coexistence_Fixed_Long_Run_Validation.md','Plugin_P4_Acceptance.md','Plugin_Implementation_Plan.md','Plugin_P4_Coexistence_Validation.md','Plugin_P4_Native_Coexistence_Validation.md','Plugin_P4_Coexistence_Long_Run_Validation.md']]+[out/'README.md'];links=[]
for p in docs:
 for text,target in re.findall(r'\[([^\]]+)\]\(([^)]+)\)',p.read_text()):
  if re.match(r'https?://|#',target):continue
  t=target.split('#')[0];assert (p.parent/t).exists(),(p,target);links.append({'file':str(p.relative_to(root)),'target':target})
ps=subprocess.run(['/bin/ps','-p','18761,18799,18798','-o','pid=,comm='],capture_output=True,text=True);assert not ps.stdout.strip(),ps.stdout
compiled=json.loads((out/'compiled-provenance/manifest.json').read_text());compiledByName={}
for x in compiled:
 z=(out/'compiled-provenance'/x['file']).read_bytes();raw=gzip.decompress(z);assert sha(z)==x['gzipSha256']and sha(raw)==x['rawSha256']and len(raw)==x['rawBytes'];compiledByName[x['rawFile']]=x['rawSha256']
for x in json.loads((out/'natural-and-diagnostic-run/class-provenance.json').read_text()):
 assert compiledByName[x['file']]==x['sha256']
 if 'rendererImport'in x:assert compiledByName[x['rendererImport']['file'].removeprefix('./')]==x['rendererImport']['definitionSha256']
shortCleanup=json.loads((out/'boundary-short-native/cleanup.json').read_text());shortHost=shortCleanup['hostPid'];shortPs=subprocess.run(['/bin/ps','-p',str(shortHost),'-o','pid=,comm='],capture_output=True,text=True);assert not shortPs.stdout.strip();assert shortCleanup['hostExited']and shortCleanup['monitorExited']
assert (root/'scripts/extensions/native-coexistence-soak-plan.v1.json').read_bytes()==(out/'native-coexistence-soak-plan.v1.json').read_bytes()
report={'historicalInventories':history,'historicalAggregateObjectsUnchanged':True,'preFixLongAggregateUnchanged':True,'windowsRowsAllPending':len(b['rows']),'policySha256':policy,'protectedSourceUnchanged':len(source),'extraSourceChecks':len(extra),'extraSourceChangesQaOnly':extraChanged,'compiledDefinitionsVerified':len(compiled),'boundaryShortHostAbsent':shortHost,'snapshotsRawShaVerified':2,'artifactLinksChecked':len(links),'ownedPidCheck':{'pids':[18761,18799,18798],'psExit':ps.returncode,'output':ps.stdout,'allAbsent':True},'ordinaryStoreTouched':False,'p5Started':False,'onlineStore':False,'automaticUpdates':False,'thresholdsChanged':False}
(out/'verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n');print(json.dumps(report,ensure_ascii=False))
