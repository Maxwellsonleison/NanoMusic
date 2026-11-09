"""Restore versioned observations into fresh temp dirs; never write raw inputs."""
import pathlib, tempfile, gzip, json, subprocess

HERE=pathlib.Path(__file__).resolve().parent
ROOT=pathlib.Path(tempfile.mkdtemp(prefix='nanomusic-warm-recovery-replay-'))


def restore(source,target):
    target.mkdir(parents=True)
    for p in source.rglob('*'):
        if not p.is_file():continue
        q=target/p.relative_to(source);q.parent.mkdir(parents=True,exist_ok=True)
        if p.suffix=='.gz':q.with_suffix('').write_bytes(gzip.decompress(p.read_bytes()))
        else:q.write_bytes(p.read_bytes())


restore(HERE/'valid-pair',ROOT/'primary')
restore(HERE/'valid-pair/A',ROOT/'withAX/A')
restore(HERE/'B-with-AX',ROOT/'withAX/B')
helper=ROOT/'memory.mjs';helper.write_bytes((HERE/'final-sources/theme-memory-analysis.mjs.txt').read_bytes())
analysis=ROOT/'analysis.mjs'
analysis.write_text((HERE/'paired-analysis.mjs.txt').read_text().replace("'/Users/cevil/develop/NanoMusic/scripts/extensions/theme-memory-analysis.mjs'",json.dumps(str(helper))))
for name,expected in [('primary','paired-noAX-analysis.json.gz'),('withAX','paired-withAX-analysis.json.gz')]:
    target=ROOT/(name+'-analysis.json')
    subprocess.run(['node',str(analysis),str(ROOT/name),str(target)],check=True,capture_output=True)
    assert json.loads(target.read_text())==json.loads(gzip.decompress((HERE/expected).read_bytes())),name
print(json.dumps({'status':'Both condition analyses reproduce exactly from Git observations and frozen sources','temporaryRoot':str(ROOT),'historicalInputsUntouched':True,'scope':'Exact counts/scalars/strict filtering, not a new live run or raw native-index replay'},indent=2))
