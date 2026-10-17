"""Offline, source-backed live-allocation grouping; never treats stacks as JS retainers."""
import pathlib,re,json,hashlib,collections,sys

def family_for_frames(frames):
 for frame in frames:
  mod=frame['module'];symbol=frame['symbol']
  if re.match(r'^(pas_|bmalloc_|(?:_?malloc|_?calloc|_?realloc|_?free)|WTF::(?:fast|tryFast|tryMalloc))',symbol):continue
  if symbol.startswith('JSC::')or re.match(r'^(operation[A-Z]|llint_|slow_path_)',symbol):return 'JavaScriptCore'
  if 'CoreText'in mod or re.search(r'^(TFont::|CTFont|TFPFont)',symbol):return 'CoreText/font'
  if symbol.startswith('WebCore::'):return 'WebCore'
  if any(x in mod for x in ['CoreGraphics','QuartzCore','Metal','IOSurface']):return 'graphics-platform'
  if any(x in mod for x in ['AVFoundation','AudioToolbox','CoreMedia','CFNetwork']):return 'media/network-platform'
  if 'nanomusic'in mod.lower():return 'NanoMusic-native'
 if any('WTF::'in f['symbol']for f in frames):return 'WTF/shared-engine'
 return 'other/unresolved-platform'

def parse_live_groups(text):
 pattern=r'^(\d+) calls? for (\d+) bytes:\s*\n(.*?)(?=^\d+ calls? for |^Binary Images:|\Z)'
 groups=[]
 for ordinal,m in enumerate(re.finditer(pattern,text,re.M|re.S),1):
  count,bytes_=int(m[1]),int(m[2]);frames=[]
  if count<1 or bytes_<count:raise ValueError('Invalid allocation group')
  for line in m[3].splitlines():
   f=re.match(r'^\s*(\d+)\s+(.+?)\s+(?:\[address\]|0x[0-9a-f]+)\s+(.+?)\s*$',line,re.I)
   if f:frames.append({'index':int(f[1]),'module':f[2].strip(),'symbol':f[3].strip()})
  if not frames or [x['index']for x in frames]!=list(range(len(frames))):raise ValueError('Incomplete/nonsequential stack frames in group '+str(ordinal))
  groups.append({'ordinal':ordinal,'count':count,'requestedBytes':bytes_,'frames':frames,'family':family_for_frames(frames),'normalizedFrameSha256':hashlib.sha256(json.dumps(frames,sort_keys=True).encode()).hexdigest(),'containsUnknownJitFrames':any('???'in f['module']or '???'in f['symbol']for f in frames)})
 if not groups:raise ValueError('No live-allocation groups; not a valid negative result')
 return groups

def parse_actual_blocks(text):
 bins=re.search(r'^All zones: \d+ nodes malloced - Sizes: (.*)$',text,re.M)
 if not bins:raise ValueError('Missing complete heap sizes')
 n=re.search(r'(?<![\d.])16KB\[(\d+)\]',bins[1]);rows=re.findall(r'^(?:\[address\]|0x[0-9a-f]+): (.*?) \((\d+) bytes\)',text,re.M|re.I)
 if not n or int(n[1])!=len(rows)or any(int(x[1])!=16384 for x in rows):raise ValueError('Actual16KiB enumeration does not reconcile')
 return [{'allocationType':t,'actualBytes':int(b)}for t,b in rows]

def parse_last_history(text):
 events=re.findall(r'^(ALLOC|FREE)\s+([^\n]+)',text,re.M)
 if not events:raise ValueError('No history events')
 kind,line=events[-1];size=re.search(r'\[size=(\d+)\]',line)
 return {'eventCount':len(events),'lastEvent':kind,'stillAllocatedInHistory':kind=='ALLOC','requestedBytes':int(size[1])if size else None,'lastStack':line,'lastIncludesHIServicesRegistration':kind=='ALLOC'and '(com.apple.HIServices) _RegisterApplication'in line}

def histogram(groups):
 result={}
 for g in groups:
  out=result.setdefault(g['family'],{'groups':0,'count':0,'requestedBytes':0});out['groups']+=1;out['count']+=g['count'];out['requestedBytes']+=g['requestedBytes']
 return result

def jsc_trigger_groups(groups):
 nearest=collections.Counter();trigger=collections.Counter()
 for g in groups:
  if g['family']!='JavaScriptCore':continue
  symbols=[f['symbol']for f in g['frames']if f['symbol'].startswith('JSC::')or re.match(r'^(operation[A-Z]|llint_)',f['symbol'])]
  if not symbols:continue
  nearest[symbols[0].split('(')[0]]+=g['count']
  caller=symbols[1]if symbols[0].startswith('JSC::LocalAllocator::')and len(symbols)>1 else symbols[0]
  trigger[caller.split('(')[0]]+=g['count']
 return {'nearestJscFrames':nearest.most_common(),'triggerAfterLocalAllocator':trigger.most_common(),'scope':'Allocation source/trigger, not JS retaining ownership'}

def analyze(root):
 root=pathlib.Path(root);run=root/'run';binding=json.loads((run/'stack-candidate-binding.json').read_text());data=json.loads((run/'background-control/result.json').read_text());evaluation=json.loads((run/'evaluation.json').read_text())
 if evaluation['status']!='valid bounded diagnostic control':raise ValueError('Incomplete diagnostic')
 out={'scope':'Full-stack-logged fixed-wave allocation origin only; not natural RSS/performance or JS retaining chains','binding':binding,'evaluation':evaluation,'elapsedMs':data['phases'][1]['endedAt']-data['phases'][0]['at'],'checkpoints':len([s for s in data['samples']if s['phase']!='control-diagnostic-hold']),'enumeratedPoints':[],'filteredSupplements':[],'nativeLeakHistories':[],'limits':['Full MallocStackLogging changes allocation bookkeeping, timing, GC opportunities and residency; cannot substitute this numeric trend for old no-stack-log runs.','CallTree [16k] includes matching VM sizes; actual heap block enumeration is separate. Native heap actual block bytes and allocation-log requested bytes can differ.','Filtered supplements occur after original enumeration; same address can free/reuse. Fresh serial pairs calibrate coverage but are not atomic snapshots.','Frame grouping identifies allocation source, not the JS source line/retainer, sole owner or proof of cache/GC/leak. Unknown/JIT frames preserved; normalized hashes may collapse anonymous addresses, so original group ordinals remain separate.'],'thresholdsChanged':False,'releaseAcceptance':'pending','windows':'pending','p5Started':False}
 for point in ['anchor60','endpoint300','calibration','endpoint-fresh']:
  text=(run/(point+'-addresses16k.txt')).read_text();blocks=parse_actual_blocks(text);counts=collections.Counter(x['allocationType']for x in blocks);probe=json.loads((run/'stack-probe-windows.json').read_text());meta=next((x for x in probe if x['label']==point+'-addresses16k'),None)
  if meta is None:meta=json.loads((run/(point+'-fresh-pair.json')).read_text())
  out['enumeratedPoints'].append({'point':point,'actualBlocks':len(blocks),'actualBytes':len(blocks)*16384,'callerTypes':[{'name':k,'count':v}for k,v in counts.most_common()],'metadata':meta})
  groups=parse_live_groups((run/(point+'-address-filtered.txt')).read_text());meta=json.loads((run/(point+'-address-filtered-metadata.json')).read_text());live=sum(g['count']for g in groups);requested=sum(g['requestedBytes']for g in groups)
  if live>meta['requestedAddressCount']:raise ValueError('Filtered live count exceeds enumerated input; ambiguity needs audit')
  out['filteredSupplements'].append({'point':point,'metadata':meta,'returnedLiveCalls':live,'requestedBytes':requested,'nominalBlockBytesIfAll16KiB':live*16384,'sizeDifferenceBytes':live*16384-requested,'families':histogram(groups),'jscTriggerGroups':jsc_trigger_groups(groups),'groups':groups,'coverageOfEarlierEnumeration':live/meta['requestedAddressCount']})
 for point in ['anchor60','endpoint300']:
  native=json.loads((run/(point+'-native/result.json')).read_text());items=[]
  for x in native.get('histories',{}).get('allocations',[]):items.append({'index':x['index'],'type':x['type'],'actualBlockBytes':x['bytes'],**parse_last_history((run/(point+'-native')/('allocation-'+str(x['index'])+'.txt')).read_text())})
  out['nativeLeakHistories'].append({'point':point,'leaks':native['nativeLeaks'],'historiesStatus':native.get('histories'),'currentLastAllocations':items})
 # The root count is useful metadata, never add inclusive tree nodes or equate VM-matching bytes to actual malloc bytes.
 out['patternCallTrees']=[]
 for p in ['capability16k','anchor60-calltree16k','endpoint300-calltree16k']:
  t=(run/(p+'.txt')).read_text();m=re.search(r'^\s*(\d+) \(([^)]+)\) << TOTAL >>',t,re.M)
  if not m:raise ValueError('No complete callTree total')
  out['patternCallTrees'].append({'point':p,'livePatternMatches':int(m[1]),'displayBytes':m[2],'scope':'Includes VM/malloc matching size; not the actual heap16KiB count'})
 return out

if __name__=='__main__':
 report=analyze(sys.argv[1]);output=pathlib.Path(sys.argv[2]);output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n');print(json.dumps({'elapsedMs':report['elapsedMs'],'enumerated':[(x['point'],x['actualBlocks'])for x in report['enumeratedPoints']],'filtered':[{k:x[k]for k in ['point','returnedLiveCalls','requestedBytes','sizeDifferenceBytes','families']}for x in report['filteredSupplements']],'current4BlockOrigins':[(x['point'],[h['lastIncludesHIServicesRegistration']for h in x['currentLastAllocations']])for x in report['nativeLeakHistories']]},ensure_ascii=False,indent=2))
