"""Owned format2 boundary and external-web unique-image fixtures. No product changes."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil

parser = argparse.ArgumentParser()
parser.add_argument("--base", required=True, type=Path)
parser.add_argument("--out", required=True, type=Path)
args = parser.parse_args()
if not args.out.is_absolute() or args.out.exists():
    raise SystemExit("new absolute output required")
repo = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("owned_images", Path(__file__).with_name("generate-cache-boundary-fixtures.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
shutil.copytree(args.base, args.out)
web = args.out / "visuals/web"
(web / "assets").mkdir()
assets = []
for i in range(128):
    name = f"image-{i + 1:03d}.png"
    data = module.image_png(1024, i)
    (web / "assets" / name).write_bytes(data)
    assets.append({"file": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                   "width": 1024, "height": 1024, "nominalRgbaBytes": 1024 * 1024 * 4})
assert len({x["sha256"] for x in assets}) == 128
for version in ["2.0.0", "2.1.0"]:
    package = args.out / "packages" / version
    (package / "assets").mkdir()
    for asset in assets:
        shutil.copyfile(web / "assets" / asset["file"], package / "assets" / asset["file"])
    manifest = json.loads((package / "manifest.json").read_text())
    manifest["capabilities"]["optional"].append("assets.read-own")
    effects = []
    for index in range(61):
        identifier = "glow" if index == 0 else f"effect-{index:02d}"
        filename = "effect.json" if index == 0 else identifier + ".json"
        color = f"#{(index * 1103515245 + 0x7457a0) & 0xffffff:06X}"
        effect = {"formatVersion": 2, "layers": [{"id": f"particles-{n}", "type": "particles",
                  "color": color, "count": 64, "speed": 2, "opacity": 1} for n in range(32)]}
        (package / filename).write_text(json.dumps(effect, indent=2) + "\n")
        effects.append({"id": identifier, "name": {"en": f"Boundary effect {index}"}, "file": filename})
    manifest["contributions"]["effects"] = effects
    (package / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    assert sum(len(x) for x in manifest["contributions"].values()) == 64
    lyric = json.loads((package / "lyrics.json").read_text())
    lyric["style"].update({"fontSize": 80, "lineHeight": 2, "contextLines": 2, "fontWeight": 700})
    (package / "lyrics.json").write_text(json.dumps(lyric, indent=2) + "\n")
# Inspection settings boundary is separate: the original mixed QA grants/settings
# remain exact for its runtime path. Never pretend this second package was activated.
settings = args.out / "inspection-settings32"
shutil.copytree(args.out / "packages/2.0.0", settings)
manifest = json.loads((settings / "manifest.json").read_text())
manifest["id"] = "dev.nanomusic.p4.settings-boundary"
manifest["capabilities"]["optional"].append("settings.own")
manifest["settings"]["fields"] = [{"id": f"field-{n}", "label": {"en": f"Field {n}"},
    "type": "number", "default": 1, "min": 0, "max": 1, "step": 0.01} for n in range(32)]
(settings / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
# The original web audio/media bridge proof is retained. Added content uses the
# existing native source prefix and no network/cache-policy changes.
script = r'''
<div id="unique-images" style="position:fixed;inset:0;opacity:.35;pointer-events:none"></div>
<script>(async()=>{
 const root=document.getElementById('unique-images'), refs=new Map(), seen=new Set();
 let loaded=0,failed=0,nominal=0;const phases=[];const start=performance.now();
 const report=(phase)=>{const alive=[...refs.values()].filter(r=>r.deref()).length;
  parent.postMessage({type:'nano-p4-unique-resources',version:1,phase,loaded,failed,
   unique:seen.size,nominalUniqueRgbaBytes:nominal,liveImageElements:alive,
   attachedImages:root.children.length,elapsedMs:performance.now()-start,
   transferBodyBytes:performance.getEntriesByType('resource').filter(r=>r.initiatorType==='img').reduce((n,r)=>n+(r.encodedBodySize||0),0)},'*');};
 for(const [phase,indices] of [['first',Array.from({length:128},(_,i)=>i)],['repeat',Array.from({length:32},(_,i)=>i)]]){
  for(const i of indices){let image=new Image();image.style.cssText='width:100%;height:100%;object-fit:cover';
   image.src='./assets/image-'+String(i+1).padStart(3,'0')+'.png';
   try{await image.decode();if(image.naturalWidth!==1024||image.naturalHeight!==1024)throw Error('dimensions');
    loaded++;if(!seen.has(i)){seen.add(i);nominal+=1024*1024*4}refs.set(loaded,new WeakRef(image));root.replaceChildren(image);
   }catch(e){failed++}image=null;
   if((loaded+failed)%8===0)report(phase);
   await new Promise(r=>setTimeout(r,750));
  }report(phase+'-complete');
 }
 for(let i=0;i<3;i++){await new Promise(r=>setTimeout(r,10000));report('natural-retirement-'+(i+1));}
})();</script>'''
with (web / "index.html").open("a") as target:
    target.write(script)
for p in args.out.rglob("*"):
    if p.is_file() and p.stat().st_nlink != 1:
        raise RuntimeError("fixture must be an independent ordinary file: " + str(p))
inventory = {"version": 1, "license": "project-owned / CC0", "assets": assets,
 "runtimeDimensions": {"contributions": 64, "effectLayers": 32, "particlesPerLayer": 64,
   "totalActiveParticles": 2048, "hostCanvasMaximum": [1920,1080], "unusedPackageImageDecodedBytes": 536870912,
   "imageCount":128,"imageSide":1024,"lyricsFontSize":80,"lyricsContextLines":2},
 "inspectionOnlyDimensions":{"settingsFields":32},
 "webLoad":{"uniqueImages":128,"repeatImages":32,"naturalRetirementSeconds":30,"nominalUniqueRgbaBytes":536870912,
   "policy":"existing no-store native protocol; no cache relief; encodedBodySize is transfer-body, not decoded RGBA"},
 "scope":"Reachable format2 layer/contribution/inspection boundaries and separate original external-web resource load; not all CPU/video/byte-limit combinations or format2 image rendering"}
(args.out / "boundary-inventory.json").write_text(json.dumps(inventory,indent=2)+"\n")
files=[{"path":str(p.relative_to(args.out)),"bytes":p.stat().st_size,"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(args.out.rglob('*')) if p.is_file() and p.name!='inventory.json']
(args.out / "inventory.json").write_text(json.dumps({"license":"project-owned / CC0", "functionalAudioSeconds":3600,"functionalVideoSeconds":120,"notPerformanceFixture":True,"files":files},indent=2)+"\n")
print(args.out)
