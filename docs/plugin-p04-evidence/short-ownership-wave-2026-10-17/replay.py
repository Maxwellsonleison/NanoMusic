"""Offline replay into a NEW temporary directory; never writes historical inputs."""
import pathlib,json,gzip,shutil,tempfile,subprocess,hashlib
here=pathlib.Path(__file__).resolve().parent;repo=here.parents[2];root=pathlib.Path(tempfile.mkdtemp(prefix='nanomusic-short-wave-replay-'))
for mode in ['ownership','allocation']:
 run=root/(mode+'-run');run.mkdir()
 for p in (here/mode/'run').rglob('*'):
  if not p.is_file():continue
  target=run/p.relative_to(here/mode/'run');target.parent.mkdir(parents=True,exist_ok=True)
  if p.suffix=='.gz':target.with_suffix('').write_bytes(gzip.decompress(p.read_bytes()))
  else:target.write_bytes(p.read_bytes())
 births=root/(mode+'-births');births.mkdir();(births/'process-births.json').write_bytes(gzip.decompress((here/mode/'process-births.json.gz').read_bytes()))
def tool(source,name):
 text=(here/source).read_text().replace('/Users/cevil/develop/NanoMusic',str(repo)).replace('/tmp/nanomusic-p4-short-ownership-wave-20261017',str(root));p=root/name;p.write_text(text);return p
analysis=tool('analysis.mjs.txt','analysis.mjs');contexts=tool('context-paths.mjs.txt','contexts.mjs');bins=tool('allocation-bins.py.txt','bins.py')
subprocess.run(['node',str(analysis),str(root)],check=True,capture_output=True)
subprocess.run(['node',str(contexts)],check=True,capture_output=True)
subprocess.run(['python3',str(bins)],check=True,capture_output=True)
expected=json.loads((here/'short-diagnostic-summary.json').read_text());actual=json.loads((root/'short-diagnostic-summary.json').read_text());assert actual==expected,'summary differs'
expectedBins=json.loads((here/'allocation-size-bin-differences.json').read_text());actualBins=json.loads((root/'allocation-size-bin-differences.json').read_text());assert actualBins==expectedBins,'size bins differ'
a=json.loads((here/'context-path-comparison.json').read_text());b=json.loads((root/'context-path-comparison.json').read_text());assert a['allOutgoingSignaturesMatch']is True and b['allOutgoingSignaturesMatch']is True
for x,y in zip(a['snapshots'],b['snapshots']):
 assert x['inputSha256']==y['inputSha256']and x['classes']==y['classes'],'graph differs'
print(json.dumps({'status':'offline replay matches all scalar summaries, exact size-bin deltas and all four full context graph analyses','temporaryReplayRoot':str(root),'inputsUntouched':True,'signatureMatch':True,'helperSources':[{'path':str(repo/'scripts/extensions'/f),'sha256':hashlib.sha256((repo/'scripts/extensions'/f).read_bytes()).hexdigest()}for f in ['theme-memory-analysis.mjs','theme-live-heap-analysis.mjs']],'scope':'Only paths replaced when materializing saved analysis source; no calculation or selection changes'},indent=2))
