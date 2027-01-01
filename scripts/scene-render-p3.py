"""Wallpaper Engine calibration for overlay, EventFollow and audio timing."""
from PIL import Image, ImageDraw
from scene_gpu import image_texture, particle, project, run

SOLID = "models/solid_instance_model_123abcde.json"
# RGB swatches read from the native preview, top to bottom.
REFERENCE = [
    [(32,32,32), (64,64,64), (92,92,92), (128,128,128), (180,180,180), (220,220,220), (174,201,253), (84,45,41)],
    [(43,32,19), (87,64,38), (125,92,55), (173,127,77), (207,180,150), (232,220,206), (203,201,252), (114,45,24)],
    [(53,32,21), (87,64,45), (114,92,68), (147,128,102), (192,180,159), (226,220,208), (187,201,252), (106,45,27)],
    [(38,32,26), (75,64,51), (108,92,73), (151,128,102), (193,180,165), (226,220,213), (188,201,253), (99,45,33)],
    [(42,32,26), (75,64,54), (103,92,80), (137,128,115), (186,180,169), (223,220,214), (180,201,253), (95,45,34)],
    [(173,127,76)] * 8,
]


def solid_model():
    return {SOLID: dict(instanced=True, material="materials/util/solidlayer_instance_4.json", solidlayer=True)}


def layer(tag, x, y, mode, alpha=1, **props):
    return dict(id=tag, origin=f"{x} {y} 0", image=SOLID, alpha=alpha, colorBlendMode=mode,
                instance=dict(combos={"version": 2}, id=90+tag, textures=["util/white"]), **props)


def fixtures(folder):
    image = Image.new("RGBA", (1280, 720))
    for i, color in enumerate(REFERENCE[0]):
        ImageDraw.Draw(image).rectangle((160*i, 0, 160*i+159, 719), fill=(*color, 255))
    entries = solid_model()
    entries.update({
        "materials/backdrop.tex": image_texture(image),
        "materials/backdrop.json": dict(passes=[dict(shader="genericimage4", textures=["backdrop"],
            blending="translucent", depthtest="disabled", depthwrite="disabled", cullmode="nocull")]),
        "models/backdrop.json": dict(autosize=True, material="materials/backdrop.json"),
    })
    objects = [dict(id=2, origin="640 360 0", size="1280 720", image="models/backdrop.json")]
    for i, mode in enumerate([11, 12, 11, 12, 0]):
        objects.append(layer(10+i, 640, 540-120*i, mode, .5 if i in (2, 3) else 1,
                             size="1280 120", color="0.67843 0.49804 0.29804"))
    yield project(folder, "overlay", (0, 0, 0), objects, entries.copy())
    background = objects[0]

    # Force both hidden passes through the graph, so presenting a stale
    # ping-pong target instead of the middle layer fails visibly.
    hidden = dict(value=True, script="export function update() { return false; }")
    objects = [layer(20+i, 640, 360, mode, size="10 6", scale="140 140 1",
                     color="0.67843 0.49804 0.29804", visible=True if i == 1 else hidden)
               for i, mode in enumerate([12, 11, 12])]
    yield project(folder, "last-hidden", (0, 0, 0), [background, *objects], entries)

    for name, life in [("follow", 100), ("retire", 1)]:
        entries, objects = {}, []
        for row in range(3):
            for i, count in enumerate([1, 2, 4, 8]):
                tag = 20 + row*10 + i
                obj = particle(entries, tag, (160+320*i, 600-240*row), alpha=0)
                parent = entries[obj["particle"]]
                parent["initializer"][0].update(min=life, max=life)
                parent["maxcount"] = parent["emitter"][0]["instantaneous"] = count
                child = particle(entries, tag+100, (0, 0), alpha=.04, blend="additive")
                preset = entries[child["particle"]]
                preset["maxcount"] = 1 if row == 0 else 32
                if row == 2:
                    preset["emitter"][0].update(instantaneous=0, rate=1.8)
                parent["children"] = [dict(id=8, name=child["particle"], type="eventfollow")]
                objects.append(obj)
        yield project(folder, name, (0, 0, 0), objects, entries)

    objects = []
    for i, result in enumerate(["WEMath.mix(0.2, 1, 0.5) + signal * 0", "delay > 1000 ? 1 : 0", "!!signal ? 1 : 0"]):
        script = """'use strict';
            import * as WEMath from 'WEMath';
            let audio = engine.registerAudioBuffers(16);
            let start;
            export function init(value) { start = Date.now(); return 0; }
            export function update(value) {
                const signal = audio.average.reduce((a,b) => a+b);
                const delay = Date.now() - start;
                return """ + result + ";}"
        objects.append(layer(70+i, 240+i*400, 360, 11, dict(value=.25, script=script), size="220 220", color="1 1 1"))
    yield project(folder, "audio", (100, 100, 100), objects, solid_model())


def verify(root):
    errors, checks = [], 0

    def check(x, y, expected, tolerance):
        nonlocal checks
        checks += 1
        actual = image.getpixel((x, y))
        if max(abs(a-b) for a, b in zip(actual, expected)) > tolerance:
            errors.append(f"{path} ({x}, {y}) got {actual}, expected {expected} ±{tolerance}")

    for name in ("overlay", "last-hidden", "follow", "retire", "audio"):
        for frame in ("t0_graph", "t0-repeat_graph", "t2_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("RGB")
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            late = frame.startswith("t2")
            tolerance = 3 if frame.endswith("legacy") else 1
            if name == "overlay":
                for j, row in enumerate(REFERENCE):
                    for i, expected in enumerate(row):
                        check(80+i*160, 60+j*120, expected, tolerance)
            elif name == "last-hidden":
                for i, expected in enumerate(REFERENCE[1]):
                    check(80+i*160, 360, expected, tolerance)
            elif name == "audio":
                for i, value in enumerate([160, 200 if late else 100, 100]):
                    check(240+i*400, 360, (value,)*3, tolerance)
            else:
                # Keep the sample away from an exact emission boundary.
                # At 1.8/s we get three births by 2s or one before retirement.
                continuous = (1 if name == "retire" else 3) if late else 0
                for i, count in enumerate([1, 2, 4, 8]):
                    for row, births in enumerate([1, 1, continuous]):
                        value = round(255 * .04 * count * births)
                        check(160+320*i, 120+240*row, (value,)*3, 5 if frame.endswith("legacy") else 1)
    print(f"{checks-len(errors)}/{checks} P3 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p3-")
