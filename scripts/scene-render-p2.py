"""P2 regression against Wallpaper Engine 2.9.74 window measurements."""
from datetime import datetime

from PIL import Image, ImageDraw
from scene_gpu import image_texture, particle, project, run, texture

# Left-edge offsets at 24px intervals on a 256px square.
SWING = [
    [0, 0, 0, 0, 0, -4, -8, -11, 0],
    [0, 16, 10, 5, 0, -4, -8, -11, 0],
    [0, -11, -7, -4, 0, 5, 10, 16, 0],
    [0, 16, 28, 12, 0, -10, -17, -11, 0],
]
HOURS = [(0, 24), (24, 0), (1, 1), (30, 32), (9, 18), (18, 7)]
LIFETIMES = [3, 4, 5, 6, 8, 10, 12, 16, 20, 30]
VISIBILITY = """
export var scriptProperties = createScriptProperties()
    .addSlider({name:'begin', label:'Start', value:0, min:0, max:48})
    .addSlider({name:'end', label:'End', value:24, min:0, max:48}).finish();
function within(t, a, b) {
    if (a < b) { return t >= a && t < b; }
    else { return t >= a || t < b; }
}
export function update(value) {
    return within(engine.timeOfDay * 24, scriptProperties.begin, scriptProperties.end);
}
"""


def layer(image):
    return {
        "materials/test.tex": image,
        "materials/test.json": dict(passes=[dict(shader="genericimage2", textures=["test"], blending="translucent",
                                               depthtest="disabled", depthwrite="disabled", cullmode="nocull")]),
        "models/test.json": dict(autosize=True, material="materials/test.json"),
    }


def fixtures(folder):
    stripe = Image.new("RGBA", (256, 256), "black")
    ImageDraw.Draw(stripe).rectangle((180, 0, 191, 255), fill="white")
    bars = []
    for i in range(4):
        values = dict(amount=.7, center=.45, point0="0 .5", point1="1 .5",
                      phase=.75 if i == 2 else .25, size=.45, feather=.01, speed=0)
        effects = [dict(id=20+i*2+j, file="effects/swing/effect.json",
                        passes=[dict(id=100+i*2+j, combos={"DOUBLESIDED": int(i != 0)}, constantshadervalues=values)])
                   for j in range(2 if i == 3 else 1)]
        bars.append(dict(id=i+2, origin=f"{160+i*320} 360 0", size="256 256", image="models/test.json", effects=effects))
    yield project(folder, "swing", (0, 0, 0), bars, layer(image_texture(stripe)))

    panels = []
    for i, (start, end) in enumerate(HOURS):
        panels.append(dict(id=i+2, origin=f"{140+i*200} 480 0", size="80 80", image="models/test.json",
                           visible=dict(value=bool(i % 2), script=VISIBILITY, scriptproperties=dict(begin=start, end=end))))
    for i in range(11):
        t = (i-1)/8
        x = max(0, min(1, t))
        expected = x*x*(3-2*x)
        script = ("import * as Curve from 'WEMath'; export function update(value) {"
                  f"return Math.abs(Curve.smoothStep(0.25, 0.75, {0.25+t/2}) - {expected}) < 0.001;" + "}")
        panels.append(dict(id=i+10, origin=f"{140+i*100} 240 0", size="80 80", image="models/test.json",
                           visible=dict(value=False, script=script)))
    yield project(folder, "daylight", (0, 0, 0), panels, layer(texture((255, 255, 255))))

    entries, dots = {}, []
    for row, options in enumerate([{}, dict(fadeintime=.5, fadeouttime=.5), dict(fadeintime=.1),
                                   dict(fadeouttime=.9), None, None]):
        for col, lifetime in enumerate(LIFETIMES):
            dot = particle(entries, 10+row*10+col, (100+col*120, 660-row*120))
            preset = entries[dot["particle"]]
            preset["initializer"][0].update(min=lifetime, max=lifetime)
            if options is not None:
                preset["operator"] = [dict(id=9, name="alphafade", **options)]
            elif row == 4:
                # Collapse the random range at its native implicit minimum.
                preset["initializer"][2] = dict(id=5, name="alpharandom", max=.05)
            else:
                preset["initializer"][2] = dict(id=5, name="alpharandom", min=1)
            dots.append(dot)
    yield project(folder, "opacity", (0, 0, 0), dots, entries)


def verify(root):
    errors, checks = [], 0

    def check(label, actual, expected, tolerance=1):
        nonlocal checks
        checks += 1
        if actual is None or abs(actual-expected) > tolerance:
            errors.append(f"{path.parent.name}/{path.name} {label}: {actual} expected {expected}")

    for name in ("swing", "daylight", "opacity"):
        for frame in ("t0_graph", "t2_graph", "t0-repeat_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("L")
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            elapsed = 2 if frame.startswith("t2") else 0
            if name == "swing":
                binary = image.point(lambda v: 255 if v > 127 else 0)
                for i, offsets in enumerate(SWING):
                    for j, offset in enumerate(offsets):
                        x, y = 32+i*320, 264+j*24
                        bounds = binary.crop((x, y, x+256, y+1)).getbbox()
                        check(f"bar {i}/{j}", bounds and bounds[0], 180+offset)
            elif name == "daylight":
                for i, on in enumerate([True, False, True, False, elapsed == 0, elapsed != 0]):
                    check(f"interval {i}", image.getpixel((140+i*200, 240)), 255 if on else 0)
                for i in range(11):
                    check(f"curve {i}", image.getpixel((140+i*100, 480)), 255)
            else:
                for i, lifetime in enumerate(LIFETIMES):
                    t = elapsed/lifetime
                    normal = 2*min(t, 1-t)
                    for j, alpha in enumerate([normal, normal, min(10*t, 1, 2*(1-t)), min(2*t, 1), .05, 1]):
                        check(f"dot {j}/{i}", image.getpixel((100+i*120, 60+j*120)), round(alpha*255))
    print(f"{checks-len(errors)}/{checks} P2 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    # Always straddle 18:00 local time, including on machines outside UTC+8.
    run(fixtures, verify, "nano-p2-", wall_clock=datetime(2024, 1, 2, 17, 59, 59).astimezone().isoformat())
