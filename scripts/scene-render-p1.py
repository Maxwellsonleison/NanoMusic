"""P1 graph and fallback GPU regression. See scene-particle-p0.py for CLI options.

Wave displacements and multiline ink bounds were sampled at 1280x720 on
Wallpaper Engine 2.9.74. The rig uses a generated single-bone translation
with exact expected positions. No workshop files or shader sources are copied.
"""
import struct

from PIL import Image, ImageDraw
from scene_gpu import image_texture, project, run, texture, u32

# Left-edge displacement of a 12-pixel stripe sampled every 32 pixels.
WAVES = [
    [-16, -38, -38, -15, 16, 38, 38, 15],
    [-12, -26, 27, 10, 12, 26, -27, -11],
    [36, 3, -32, -39, -11, 26, 41, 19],
    [0] * 8,
]
# Quarter-cycle phase, half mask, both inputs, then one full cycle.
PHASES = [
    [-38, -15, 16, 38, 38, 15, -16, -38],
    [-8, -19, -19, -8, 8, 19, 19, 8],
    [-19, -7, 8, 19, 19, 8, -8, -19],
    WAVES[0],
]
# Vertical bounds relative to each 360px row. Two lines then three
# lines at 8, 12, 16pt. The pixel font has a large nonzero line gap.
FONTS = {
    "RobotoMono-Regular": [(152, 219), (138, 239), (123, 259), (130, 241), (105, 272), (79, 303)],
    "NotoSans-Regular": [(152, 220), (138, 241), (123, 261), (129, 243), (104, 275), (77, 307)],
    "8bitOperatorPlus8-Regular": [(151, 209), (136, 224), (121, 239), (132, 228), (107, 253), (83, 277)],
}


def material(texture):
    return dict(passes=[dict(shader="genericimage2", textures=[texture], blending="translucent",
                             cullmode="nocull", depthtest="disabled", depthwrite="disabled")])


def rig():
    def floats(*values):
        return struct.pack("<" + "f" * len(values), *values)

    # MDLV0023, four vertices with one full-weight influence each.
    data = bytearray(b"MDLV0023" + bytes(12) + u32(4 * 80))
    for x, y in [(0, 0), (1, 0), (1, 1), (0, 1)]:
        data += floats(64*x-32, 64*y-32, 0, 0, 0, 1, 1, 0, 0, 1)
        data += u32(0, 0, 0, 0) + floats(1, 0, 0, 0, x, y)
    data += u32(12) + struct.pack("<6H", 0, 1, 2, 0, 2, 3)
    bind = u32(1) + b"root\0" + u32(0, 0xffffffff, 64) + floats(*(int(i % 5 == 0) for i in range(16))) + b"{}\0"
    data += b"MDLS0004\0" + u32(len(data) + 13 + len(bind)) + bind
    keys = b"".join(floats(dx, 0, 0, 0, 0, 0, 1, 1, 1) for dx in (0, 80, 160, 80, 0))
    clip = u32(1, 42, 0) + b"move\0loop\0" + floats(1) + u32(4, 0, 1, 0, len(keys)) + keys
    data += b"MDLA0006\0" + u32(len(data) + 13 + len(clip)) + clip
    return bytes(data)


def fixtures(folder):
    for font in FONTS:
        labels = [dict(id=i+2, text="X\nX" if i < 3 else "X\nX\nX", origin=f"{220+i%3*420} {540-i//3*360} 0",
                       size="400 280", font=f"fonts/{font}.ttf", pointsize=[8, 12, 16][i % 3],
                       horizontalalign="center", verticalalign="center") for i in range(6)]
        yield project(folder, font, (0, 0, 0), labels, {})

    bar = Image.new("RGBA", (256, 256), "black")
    ImageDraw.Draw(bar).rectangle((122, 0, 133, 255), fill="white")
    entries = {"materials/bar.tex": image_texture(bar), "materials/bar.json": material("bar"),
               "models/bar.json": dict(autosize=True, material="materials/bar.json")}
    bars = []
    for i in range(4):
        obj = dict(id=i+2, origin=f"{160+i*320} 360 0", size="256 256", image="models/bar.json")
        if i != 3:
            values = dict(direction=0, speed=0, scale=6.2831853, strength=.4)
            if i == 1:
                values.update(speed2=0, scale2=12.56637)
            if i == 2:
                values.update(point0="0 .2", point1="1 .2", point2="1 1", point3="0 1")
            combo = [{}, {"DUALWAVES": 1}, {"PERSPECTIVE": 1}][i]
            obj["effects"] = [dict(id=i+20, file="effects/waterwaves/effect.json",
                                   passes=[dict(id=i+100, combos=combo, constantshadervalues=values)])]
        bars.append(obj)
    yield project(folder, "waves", (0, 0, 0), bars, entries)

    entries.update({"materials/phase.tex": texture((64,)*3), "materials/half.tex": texture((128,)*3)})
    masks = [[None, None, "phase"], [None, "half"], [None, "half", "phase"], [None, "dot", "dot"]]
    for i, paths in enumerate(masks):
        combo = {"MASK": int(bool(paths[1])), "TIMEOFFSET": int(len(paths) == 3)}
        values = dict(direction=0, speed=0, scale=6.2831853, strength=.4)
        bars[i]["effects"] = [dict(id=i+20, file="effects/waterwaves/effect.json",
                                   passes=[dict(id=i+100, textures=paths, combos=combo, constantshadervalues=values)])]
    yield project(folder, "phase", (0, 0, 0), bars, entries)

    helper = "function start(anim, n=1) { anim.play(); anim.setFrame(anim.frameCount * n); } shared.begin = start;"
    caller = "export function init(v) { shared.begin(thisObject.getAnimation(), scriptProperties.t); return v; }"
    objects = [dict(id=9, solid=True, visible=dict(value=True, script=helper))]
    for i in range(3):
        layer = dict(id=40+i, animation=42, rate=0, blend=1,
                     visible=dict(value=True, script=caller, scriptproperties=dict(t=i/4)))
        objects.append(dict(id=2+i, origin=f"480 {540-i*180} 0", size="64 64",
                            image="models/rig.json", animationlayers=[layer]))
    yield project(folder, "rig", (0, 0, 0), objects, {
        "models/rig.mdl": rig(), "materials/rig.json": material("dot"),
        "models/rig.json": dict(autosize=True, material="materials/rig.json", puppet="models/rig.mdl"),
    })


def verify(root):
    errors, checks = [], 0

    def check(label, actual, expected, tolerance=1):
        nonlocal checks
        checks += 1
        if actual is None or any(abs(x-y) > tolerance for x, y in zip(actual, expected, strict=True)):
            errors.append(f"{path.parent.name}/{path.name} {label}: {actual} expected {expected}")

    for name in [*FONTS, "waves", "phase", "rig"]:
        for frame in ("t0_graph", "t2_graph", "t0-repeat_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("L").point(lambda value: 255 if value > 127 else 0)
            check("resolution", image.size, (1280, 720), 0)
            if name in FONTS:
                for i, expected in enumerate(FONTS[name]):
                    x, y = 20+i%3*420, i//3*360
                    box = image.crop((x, y, x+400, y+360)).getbbox()
                    check(f"label {i}", box and box[1::2], expected, 2)
            elif name in ("waves", "phase"):
                for i, samples in enumerate(WAVES if name == "waves" else PHASES):
                    x = 32+i*320
                    for row, offset in enumerate(samples):
                        y = 248+32*row
                        box = image.crop((x, y, x+256, y+1)).getbbox()
                        check(f"bar {i}/{row}", box and box[::2], (122+offset, 134+offset))
            else:
                for i in range(3):
                    x, y = 480+i*80, 180+i*180
                    box = image.crop((0, y-90, 1280, y+90)).getbbox()
                    check(f"pose {i}", box, (x-32, 58, x+32, 122))
    print(f"{checks-len(errors)}/{checks} P1 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:20]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p1-")
