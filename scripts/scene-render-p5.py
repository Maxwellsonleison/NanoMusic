"""Calibrated sprite motion, force fields and size ramps. See docs/scene-p5-regression.md."""
import math

from PIL import Image, ImageDraw

from scene_gpu import image_texture, particle, project, run

# WE 2.9.74 measurements near 2 seconds, in tile order. Pairs are (dx, dy)
# in design pixels, scalars are signed radians except for sizes (width in px).
REFERENCE = {
    "drag": [
        (56, 0), (48, 0), (41, 0), (31, 0), (20, 0), (11, 0),
        (37, 0), (33, 0), (30, 0), (25, 0), (18, 0), (11, 0),
        -2.009, -1.709, -1.467, -1.113, -0.703, -0.380,
        -2.063, -1.846, -1.661, -1.369, -0.986, -0.610,
    ],
    "spin": [
        0, -0.501, -1, -1.571, 0.75, 1.571,
        0, -0.501, -1, -1.571, 0.75, 1.571,
        -2.013, -2.514, -3.013, 2.7, -1.264, -0.443,
        0, -1.007, -2.013, 3.122, 1.51, -3.122,
    ],
    "fields": [
        (56, 0), (33, 0), (21, 0), (22, 0), (1, 21), (1, 22),
        (0, 0), (0, 0), (0, 0), (7, 0), (11, 0), (19, 0),
        (19, 0), (19, 0), (19, 0), (20, 0), (29, 0), (10, 0),
        (1, 21), (1, 22), (0, 11), (1, -21), (-21, 1), (21, -1),
    ],
    "swirl": [
        (56, 0), (33, 0), (21, 0), (22, 0), (1, 21), (1, 22),
        (14, 0), (12, 0), (9, 0), (6, 0), (12, 0), (12, 0),
        (5, 27), (4, 23), (3, 17), (1, 11), (4, 24), (4, 23),
        (20, 25), (17, 21), (12, 16), (7, 10), (17, 22), (17, 21),
    ],
    "speed": [
        (44, 0), (0, 0), (22, 0), (66, 0), (44, 0), (44, 0),
        (24, 0), (0, 0), (12, 0), (37, 0), (24, 0), (24, 0),
        (21, 0), (0, 0), (10, 0), (31, 0), (21, 0), (21, 0),
        (1, 21), (0, 0), (0, 10), (2, 31), (1, 21), (1, 21),
    ],
    "sizes": [
        34, 28, 22, 18, 14, 10, 52, 55, 55, 52, 38, 26,
        30, 30, 30, 30, 30, 30, 26, 34, 42, 46, 52, 55,
    ],
}
ANGLES = [0, 0.5, 1, 1.57, -0.75, -1.57]


def move(gravity=0, drag=0):
    return dict(name="movement", drag=drag, gravity=f"{gravity} 0 0")


def attract(scale, origin=0, threshold=1000):
    return dict(name="controlpointattract", origin=f"{origin} 0 0", threshold=threshold, scale=scale)


def vortex(speed, offset=100, outer=500):
    return dict(name="vortex", offset=f"{offset} 0 0", distanceinner=0, distanceouter=outer,
                speedinner=speed, speedouter=0, axis="0 0 1", flags=0)


def change(a, b, start=0, end=1):
    return dict(name="sizechange", startvalue=a, endvalue=b, starttime=start, endtime=end)


def ops(p, *operators):
    p["operator"] = [dict(id=11+j, **op) for j, op in enumerate(operators)]


def fixed(p, name, value):
    p["initializer"].append(dict(id=5+len(p["initializer"]), name=name, min=value, max=value))


def fixtures(folder):
    stripe = Image.new("RGBA", (128, 128))
    ImageDraw.Draw(stripe).rectangle((64, 56, 127, 71), fill="white")

    def dot(index, size=40, life=50, velocity=0, shift=0, arm=False):
        row, col = divmod(index, 6)
        obj = particle(entries, 10+index, (100+210*col+shift, 630-180*row))
        objects.append(obj)
        p = entries[obj["particle"]]
        p["emitter"][0].update(distancemin=0, distancemax=0, origin=f"{-shift} 0 0")
        p["initializer"][0].update(min=life, max=life)
        p["initializer"][1].update(min=size, max=size)
        if velocity:
            fixed(p, "velocityrandom", f"{velocity} 0 0")
        if arm:
            entries[p["material"]]["passes"][0]["textures"] = ["arm"]
        return p

    entries, objects = {"materials/arm.tex": image_texture(stripe)}, []
    for i, drag in enumerate([0, 0.25, 0.5, 1, 2, 4]):
        ops(dot(i, velocity=28), move(drag=drag))
        ops(dot(i+6), move(18, drag))
        for row in (2, 3):
            p = dot(i+row*6, size=256, arm=True)
            fixed(p, "angularvelocityrandom", "0 0 1" if row == 2 else "0 0 0")
            ops(p, dict(name="angularmovement", drag=drag, force="0 0 1" if row == 3 else "0 0 0"))
    yield project(folder, "drag", (10, 10, 10), objects, entries)

    entries, objects = {"materials/arm.tex": image_texture(stripe)}, []
    for i, angle in enumerate(ANGLES):
        for row in range(4):
            p = dot(i+row*6, size=240, arm=True)
            fixed(p, "rotationrandom", f"0 0 {angle if row < 3 else 0}")
            if row:
                fixed(p, "angularvelocityrandom", f"0 0 {[0, 0, 1, angle][row]}")
                ops(p, dict(name="angularmovement", drag=0, force="0 0 0"))
    yield project(folder, "spin", (10, 10, 10), objects, entries)

    for name in ("fields", "swirl"):
        entries, objects = {}, []
        # Time and gravity references, followed by both orders of each operator.
        ops(dot(0, velocity=28), move())
        ops(dot(1), move(16))
        for i in range(2, 6):
            p = dot(i)
            p["controlpoint"].append(dict(id=1, flags=0, offset="100 0 0"))
            field = dict(attract(16, 0, 10000), controlpoint=1) if i < 4 else vortex(16, outer=10000)
            ops(p, *([field, move()] if i % 2 else [move(), field]))

        for i in range(6):
            if name == "fields":
                radius = [50, 100, 101, 150, 200, 1000][i]
                ops(dot(i+6, shift=100), move(), attract(16, 0, radius))
                a = attract(16, [0, 50, -50, 0, 0, 0][i])
                b = attract([0, 0, 0, 0, 8, -8][i])
                ops(dot(i+12, shift=100), *([a, move()] if i == 3 else [move(), a, b]))
                v = dict(vortex(16), speedouter=16)
                variant = [v, v, vortex(16, outer=200), dict(v, axis="0 0 -1"),
                           dict(v, offset="0 100 0"), dict(v, offset="0 -100 0")][i]
                ops(dot(i+18), *([v, move()] if i == 1 else [move(), variant]))
            else:
                a, b, v = attract(30, 0, 150), attract(-36, 0, 40), vortex(40, 0, 90)
                m = move(drag=[0.5, 1, 2, 4, 1, 1][i])
                for row, fields in enumerate(([a, b], [v], [a, b, v]), start=1):
                    if i == 5:
                        fields.reverse()
                    sequence = [*fields, m] if i == 4 else [m, *fields]
                    ops(dot(i+row*6, shift=30), *sequence)
        yield project(folder, name, (10, 10, 10), objects, entries)

    entries, objects = {}, []
    for i in range(6):
        for row in range(4):
            index = i+6*row
            p = dot(index, velocity=22 if not row else 0)
            if i < 5:
                objects[-1]["instanceoverride"] = dict(id=200+index, speed=[1, 0, 0.5, 1.5, 1][i],
                                                        lifetime=2 if i == 4 else 1, size=1, count=1)
            if row == 2:
                p["controlpoint"].append(dict(id=1, flags=0, offset="100 0 0"))
                ops(p, move(), dict(attract(16, 0, 10000), controlpoint=1))
            elif row == 3:
                ops(p, move(), vortex(16, outer=10000))
            else:
                ops(p, move(12 if row else 0))
    yield project(folder, "speed", (10, 10, 10), objects, entries)

    entries, objects = {}, []
    for i, life in enumerate([3.2, 4, 5, 6, 8, 12]):
        for row, ramps in enumerate([
            [change(0, 1)], [change(0, 1, end=0.35), change(1, 0, 0.6)],
            [change(1, 0.5), change(0.5, 1)],
            [change(0, 1, end=0.05), dict(name="sizechange", starttime=0.2)],
        ]):
            ops(dot(i+6*row, size=110, life=life), *ramps)
    yield project(folder, "sizes", (0, 0, 0), objects, entries)


def measure(tile, kind):
    box = tile.getbbox()
    if not box:
        return None
    left, top, right, bottom = box
    if kind == "width":
        return right-left
    if kind == "position":
        return ((left+right)/2-99, 89-(top+bottom)/2)
    # Centroid of an asymmetric half-bar disambiguates a 180 degree turn.
    pixels = tile.load()
    dx = dy = 0
    for y in range(top, bottom):
        for x in range(left, right):
            if pixels[x, y]:
                dx += x+0.5-99
                dy += 89-y-0.5
    return math.atan2(dy, dx) if dx or dy else None


def matches(kind, actual, expected):
    if actual is None or expected is None:
        return actual is expected
    if kind == "width":
        return abs(actual-expected) <= 2
    if kind == "position":
        return max(abs(a-b) for a, b in zip(actual, expected)) <= 1
    return abs(math.remainder(actual-expected, math.tau)) <= 0.05


def verify(root):
    checks, errors = 0, []
    for name, values in REFERENCE.items():
        for frame in ("t0_graph", "t0-repeat_graph", "t2_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("L").point(lambda v: 255 if v > 127 else 0)
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            for i, value in enumerate(values):
                row, col = divmod(i, 6)
                x, y = 100+210*col, 90+180*row
                if name == "sizes":
                    kind, initial = "width", 28 if row == 2 else None
                elif isinstance(value, tuple):
                    kind, initial = "position", (0, 0)
                else:
                    kind, initial = "angle", -ANGLES[col] if name == "spin" and row < 3 else 0
                expected = value if frame.startswith("t2") else initial
                actual = measure(image.crop((x-99, y-89, x+99, y+89)), kind)
                checks += 1
                if not matches(kind, actual, expected):
                    errors.append(f"{name}/{frame} tile {i} {kind}: {actual} expected {expected}")
    print(f"{checks-len(errors)}/{checks} P5 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p5-")
