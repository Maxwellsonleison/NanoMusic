"""Shared synthetic scene packaging and graph capture runner."""
import argparse
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from io import BytesIO

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]

def u32(*values):
    return struct.pack("<" + "I" * len(values), *values)


def texture(rgb):
    return image_texture(Image.new("RGBA", (32, 32), (*rgb, 255)))


def image_texture(image, *, clamp=True):
    payload = BytesIO()
    width, height = image.size
    image.save(payload, "PNG")
    return (b"TEXV0005\0TEXI0001\0" + u32(0, 2 if clamp else 0, width, height, width, height, 0xffffffff)
            + b"TEXB0003\0" + u32(1, 13, 1, width, height, 0, 0, len(payload.getvalue())) + payload.getvalue())


def project(folder, name, bg, objects, entries):
    scene = dict(camera=dict(center="0 0 -1", eye="0 0 0", up="0 1 0"),
                 general=dict(orthogonalprojection=dict(width=1280, height=720),
                              clearcolor="0 0 0", clearenabled=True, bloom=False),
                 objects=[dict(id=1, image="models/bg.json", origin="640 360 0", size="1280 720"), *objects])
    entries.update({
        "scene.json": scene, "materials/bg.tex": texture(bg), "materials/dot.tex": texture((255, 255, 255)),
        "models/bg.json": dict(material="materials/bg.json", size="1280 720"),
        "materials/bg.json": dict(passes=[dict(shader="genericimage2", textures=["bg"], blending="normal")]),
    })
    header, data = bytearray(u32(8) + b"PKGV0024" + u32(len(entries))), bytearray()
    for path, value in entries.items():
        blob = value if isinstance(value, bytes) else json.dumps(value).encode()
        header.extend(u32(len(path)) + path.encode("ascii") + u32(len(data), len(blob)))
        data.extend(blob)
    dest = folder / name
    dest.mkdir()
    (dest / "scene.pkg").write_bytes(header + data)
    (dest / "project.json").write_text(json.dumps(dict(title=name, workshopid=name, type="scene", file="scene.json")))
    return dest


def particle(entries, tag, xy, alpha=1, cut=None, tint=None, color="255 255 255",
             blend="translucent", world=False, offset=0, cp=0, box=False, **props):
    mat, path = f"materials/p{tag}.json", f"particles/p{tag}.json"
    values = {"ui_editor_properties_cutout_" + k: v for k, v in zip(("start", "end", "opacity"), cut or [])}
    entries[mat] = dict(passes=[dict(shader="genericparticle", textures=["dot"], blending=blend,
        depthtest="disabled", depthwrite="disabled", cullmode="nocull",
        combos={"CUTOUT": int(bool(cut))}, constantshadervalues=values)])
    emitter = dict(id=2, name="sphererandom", instantaneous=1, rate=0, origin=f"{offset} 0 0",
                   distancemin=.1, distancemax=.2, directions="1 1 1", speedmin=0, speedmax=0)
    if box:
        emitter.update(name="boxrandom", instantaneous=64, distancemin="40 30 0", distancemax="40 30 0")
    fields = [("lifetimerandom", 100), ("sizerandom", 80), ("alpharandom", alpha)]
    if color is not None:
        fields.append(("colorrandom", color))
    entries[path] = dict(flags=int(world), material=mat, maxcount=emitter["instantaneous"], emitter=[emitter],
        controlpoint=[dict(id=0, flags=0, offset=f"{cp} 0 0")],
        initializer=[dict(id=i, name=k, min=v, max=v) for i, (k, v) in enumerate(fields, 3)],
        operator=[], renderer=[dict(id=7, name="sprite")])
    if tint:
        props["instanceoverride"] = dict(id=tag + 1000, colorn=" ".join(map(str, tint)))
    return dict(id=tag, particle=path, origin=f"{xy[0]} {xy[1]} 0", **props)


def run(fixtures, verify, prefix, *, wall_clock=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, help="New or empty working directory")
    parser.add_argument("--verify", type=Path, help="Check existing graph capture directory")
    parser.add_argument("--generate-only", action="store_true")
    args = parser.parse_args()
    if args.verify:
        verify(args.verify)
    else:
        work = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix=prefix))
        work.mkdir(parents=True, exist_ok=True)
        if any(work.iterdir()):
            parser.error("--out must be empty")
        print(f"GPU probes: {work}", flush=True)
        projects = list(fixtures(work))
        if not args.generate_only:
            command = ["node", "--experimental-strip-types", "scripts/scene-graph-capture.ts",
                       "--out", str(work / "capture"), "--live-startup", "--timepoint", "0", "--timepoint", "2"]
            if wall_clock is not None:
                command.extend(["--wall-clock", wall_clock])
            for directory in projects:
                command.extend(["--directory", str(directory)])
            subprocess.run(command, cwd=ROOT, check=True)
            verify(work / "capture")
