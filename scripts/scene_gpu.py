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


def image_texture(image):
    payload = BytesIO()
    width, height = image.size
    image.save(payload, "PNG")
    return (b"TEXV0005\0TEXI0001\0" + u32(0, 2, width, height, width, height, 0xffffffff)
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


def run(fixtures, verify, prefix):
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
            for directory in projects:
                command.extend(["--directory", str(directory)])
            subprocess.run(command, cwd=ROOT, check=True)
            verify(work / "capture")
