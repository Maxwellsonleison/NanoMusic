"""Offline exact replay from versioned observations and frozen analysis tools."""
import gzip,json,pathlib,subprocess,tempfile
HERE=pathlib.Path(__file__).resolve().parent
ROOT=pathlib.Path(tempfile.mkdtemp(prefix='nanomusic-posthoc-replay-'))
def j(p):return json.loads(gzip.decompress(p.read_bytes())if p.suffix=='.gz'else p.read_bytes())
def restore(src,dst):
 dst.mkdir(parents=True)
 for p in src.rglob('*'):
  if p.is_file():
   q=dst/p.relative_to(src);q.parent.mkdir(parents=True,exist_ok=True)
   if p.suffix=='.gz':q.with_suffix('').write_bytes(gzip.decompress(p.read_bytes()))
   else:q.write_bytes(p.read_bytes())
restore(HERE/'run',ROOT/'run')
for name in ['theme-memory-analysis.mjs','theme-live-heap-analysis.mjs','theme-posthoc-heap-analysis.mjs','theme-posthoc-heap-analysis.test.mjs']:(ROOT/name).write_bytes((HERE/'sources'/(name+'.txt')).read_bytes())
helper=ROOT/'theme-memory-analysis.mjs'
for name in ['natural','native']:
 code=(HERE/(name+'-analysis.mjs.txt')).read_text().replace("'/Users/cevil/develop/NanoMusic/scripts/extensions/theme-memory-analysis.mjs'",json.dumps(str(helper)))
 tool=ROOT/(name+'-analysis.mjs');tool.write_text(code);target=ROOT/(name+'-analysis.json')
 subprocess.run(['node',str(tool),str(ROOT/'run'),str(target)],check=True,capture_output=True)
 expected=HERE/(name+'-analysis.json');expected=expected if expected.exists()else expected.with_suffix('.json.gz')
 assert j(target)==j(expected),name
for arm in ['A','B']:
 target=ROOT/(arm+'-heap-analysis.json')
 subprocess.run(['node',str(ROOT/'theme-posthoc-heap-analysis.mjs'),str(HERE/arm/'snapshot-timeline.json.gz'),str(target)],check=True,capture_output=True)
 assert j(target)==j(HERE/(arm+'-heap-analysis.json')),arm
subprocess.run(['node',str(ROOT/'theme-posthoc-heap-analysis.test.mjs')],check=True,capture_output=True)
print(json.dumps({'status':'Natural/native/two-heap outputs exactly reproduced from Git evidence','temporaryRoot':str(ROOT),'sourceToolsFrozen':True,'rawInputsUntouched':True,'scope':'No live app/native query or new acceptance run'},indent=2))
