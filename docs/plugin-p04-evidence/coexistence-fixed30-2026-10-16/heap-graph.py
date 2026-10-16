import json,collections,hashlib,sys
from pathlib import Path
source=Path(sys.argv[1]);d=json.loads(source.read_text());ns=d['nodes'];es=d['edges'];names=d['nodeClassNames'];ts=d['edgeTypes'];ens=d['edgeNames']
nodes={ns[i]:{'id':ns[i],'class':names[ns[i+2]],'selfBytes':ns[i+1],'flags':ns[i+3]}for i in range(0,len(ns),4)}
inc=collections.defaultdict(list);out=collections.defaultdict(list)
for i in range(0,len(es),4):
 a,b,t,k=es[i:i+4];label=ens[k]if ts[t]in ['Property','Variable']else str(k);inc[b].append((a,ts[t],label));out[a].append((b,ts[t],label))
def edge(a,t,k):return {'node':nodes[a],'edgeType':t,'edgeName':k}
contexts=[]
for n in nodes.values():
 if n['class']=='WebGL2RenderingContext':
  contexts.append({'node':n,'incoming':[edge(a,t,k)for a,t,k in inc[n['id']]],'outgoing':[edge(a,t,k)for a,t,k in out[n['id']]]})
hooks=[]
for a,edges in list(out.items()):
 for b,t,k in edges:
  if nodes[a]['class']=='Window' and t=='Property' and k.startswith('__nanomusic') and any(x in k for x in ['Graph','Scene','RenderBackend','Puppet']):hooks.append({'from':nodes[a],'to':nodes[b],'edgeName':k})
canvases=[]
for n in nodes.values():
 if n['class']=='HTMLCanvasElement':
  canvases.append({'node':n,'incoming':[edge(a,t,k)for a,t,k in inc[n['id']]]})
result={'source':str(source),'sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'contexts':contexts,'sceneDiagnosticWindowProperties':hooks,'canvases':canvases,'scope':'All directly reported incoming edges, including internal roots; absent JS owner does not establish native lifetime or memory payload. Class includes prototype. Snapshot node IDs only compare within same target sequence.'}
Path(sys.argv[2]).write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({'contexts':len(contexts),'actualLargeContexts':sum(x['node']['selfBytes']>1024 for x in contexts),'sceneWindowHooks':len(hooks),'canvases':len(canvases)}))
