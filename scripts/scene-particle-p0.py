"""Deterministic P0 GPU regression, calibrated against Wallpaper Engine 2.9.74.

Run from the repository root with Python 3, Pillow and the Tauri dev toolchain.
The synthetic projects contain only generated solid textures. For another
renderer, use --generate-only and then --verify <capture root>.
"""
import argparse
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from io import BytesIO

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
A = [.05, .1, .125, .15, .175, .2, .25, .375, .5, .625, .75, 1]
B = [.01, .08, .13, .19, .24, .33, .44, .6, .72, .78, .9, .98]
WHITE = (1, 1, 1)
# Background bytes, normalized tint, alpha inputs and (start, end, opacity).
CASES = {
    "alpha": ((0, 0, 0), WHITE, A, [(.1, .2, 1), (.25, .75, .8)]),
    "thresholds": ((0, 0, 0), WHITE, B, [(.07, .48, .65), (.38, .92, .93)]),
    "blue": ((36, 64, 96), WHITE, B, [(.12, .53, .92), (.4, .73, .5)]),
    "tinted": ((170, 65, 32), (.42, .67, .93), B, [(.2, .63, .75), (.16, .82, .84)]),
}


def u32(*values):
    return struct.pack("<" + "I" * len(values), *values)


def texture(rgb):
    payload = BytesIO()
    Image.new("RGBA", (32, 32), (*rgb, 255)).save(payload, "PNG")
    return (b"TEXV0005\0TEXI0001\0" + u32(0, 2, 32, 32, 32, 32, 0xffffffff)
            + b"TEXB0003\0" + u32(1, 13, 1, 32, 32, 0, 0, len(payload.getvalue())) + payload.getvalue())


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


def fixtures(folder):
    for name, (bg, tint, alphas, cuts) in CASES.items():
        entries, objects = {}, []
        for row, cut in enumerate([None, *cuts]):
            for col, alpha in enumerate(alphas):
                objects.append(particle(entries, 10 + row * 20 + col, (90 + col * 100, 630 - row * 180),
                                        alpha, cut, None if tint == WHITE else tint))
        for col in range(12):
            objects.append(particle(entries, 80 + col, (90 + col * 100, 90), color="0 255 0",
                                    tint=[None, (1, 0, 0), (.68, .36, .36)][col // 4]))
        yield project(folder, name, bg, objects, entries)
    entries = {}
    transform = dict(scale="2 1 1", angles="0 0 1.57079633")
    objects = [dict(id=2, origin="240 580 0", name="anchor", solid=True, **transform),
               particle(entries, 10, (0, 0), parent=2, offset=30),
               particle(entries, 11, (30, 80), parent=2),
               particle(entries, 12, (440, 580), offset=30, world=True, **transform),
               particle(entries, 13, (640, 580), offset=20, cp=15, world=True, **transform),
               particle(entries, 14, (840, 580), offset=40, scale="-1 1 1"),
               particle(entries, 15, (1080, 580), offset=30, angles="0 0 -1.57079633"),
               particle(entries, 16, (220, 360), box=True)]
    for i in range(6):
        objects.append(particle(entries, 20 + i, (140 + 200 * i, 140), tint=(.447059, .086275, .086275),
                                color=[None, "255 255 255", "0 255 0"][i % 3],
                                blend="translucent" if i < 3 else "additive"))
    yield project(folder, "space", (0, 0, 0), objects, entries)


def verify(root):
    errors, checks = [], 0

    def check(label, actual, expected, tolerance=1):
        nonlocal checks
        checks += 1
        if actual is None or max(abs(x - y) for x, y in zip(actual, expected)) > tolerance:
            errors.append(f"{label}: {actual} expected {expected}")

    for name in [*CASES, "space"]:
        image = Image.open(root / name / "batch1_t2_graph.png").convert("RGB")
        check(name, image.size, (1280, 720), 0)
        if name == "space":
            # Native positions in bottom-left design coordinates. Check all
            # four edges so a doubled sprite cannot pass a centre-only test.
            for x, y, w, h in [(160, 640, 40, 80), (240, 640, 40, 80), (470, 580, 40, 40),
                               (660, 610, 40, 40), (800, 580, 40, 40), (1080, 550, 40, 40)]:
                crop = image.crop((x - 38, 720 - y - 60, x + 38, 720 - y + 60))
                check(f"bounds {x}", crop.getbbox(), (38-w//2, 60-h//2, 38+w//2, 60+h//2))
            for dx, dy in [(-40, -30), (-40, 30), (40, -30), (40, 30), (0, 0)]:
                check(f"box {dx},{dy}", image.getpixel((220+dx, 360+dy)), (255,)*3 if dx else (0,)*3)
            for i in range(6):
                check(f"tint {i}", image.getpixel((140 + 200*i, 580)), (51, 2, 2) if i % 3 else (114, 22, 22))
            continue
        bg, tint, alphas, cuts = CASES[name]
        for row, cut in enumerate([None, *cuts]):
            for col, a in enumerate(alphas):
                if cut:
                    lo, hi, opacity = cut
                    x = min(1, max(0, (a-lo)/(hi-lo)))
                    a = opacity * x*x * (3-2*x)
                expected = tuple(round(base*(1-a) + 255*k*k*a) for base, k in zip(bg, tint))
                check(f"{name} {row},{col}", image.getpixel((90 + 100*col, 90 + 180*row)), expected)
        for col in range(12):
            check(f"{name} override {col}", image.getpixel((90+100*col, 630)),
                  [(0, 255, 0), (255, 0, 0), (118, 33, 33)][col//4])
    print(f"{checks - len(errors)}/{checks} P0 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:20]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, help="New or empty working directory")
    parser.add_argument("--verify", type=Path, help="Check existing graph capture directory")
    parser.add_argument("--generate-only", action="store_true")
    args = parser.parse_args()
    if args.verify:
        verify(args.verify)
    else:
        work = args.out.resolve() if args.out else Path(tempfile.mkdtemp(prefix="nano-p0-"))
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
