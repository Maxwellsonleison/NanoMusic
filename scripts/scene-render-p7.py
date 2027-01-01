"""WE sprite oscillation probes. See docs/scene-p7-regression.md."""
import math

from PIL import Image

from scene_gpu import particle, project, run


def wave(kind, freq, low, high, phase=0, **options):
    return dict(name="oscillate"+kind, frequencymin=freq, frequencymax=freq,
                scalemin=low, scalemax=high, phasemin=phase, phasemax=phase, **options)


def operators(name, kind, row, col):
    if row == 0:
        return [dict(name="alphachange", startvalue=0, endvalue=1)]
    if name.startswith("blend-"):
        t = PHASES[col]
        value = 32 if kind == "position" else 0.25
        a = wave(kind, 0.75, value, value, mask="1 0 0")
        if row == 1:
            return [dict(a, blendinstart=0, blendinend=t)]
        if row == 2:
            return [dict(a, blendinstart=t, blendinend=t+0.2)]
        if row == 3:
            return [dict(a, blendoutstart=t, blendoutend=t+0.2)]
        return [a, dict(a)]
    if name == "stack":
        a = wave(kind, 0.75, 24, 24, mask="1 0 0")
        b = wave(kind, 0.5, 16, 16, mask="-1 0 0")
        m = dict(name="movement", gravity="0 0 0")
        if row == 1:
            return [dict(a, mask=f"{[0, 0.25, 0.5, 1, -0.5, -1][col]} 0 0")]
        if row == 2:
            return [a, b] if col % 2 else [a]
        if row == 3:
            return [[a, m], [m, a], [a, b, m], [m, a, b], [a, m, b], [b, m, a]][col]
        return [dict(a, onlywhenmoving=True), m]
    if name == "axes":
        a = wave(kind, 0.75, 24, 24, mask="1 0 0", onlywhenmoving=row != 1)
        m = dict(name="movement", gravity=["0 0 0", "0 5 0", "5 0 0", "0.01 0 0"][row-1])
        return [a, m] if col % 2 else [m, a]
    if name in ("phase", "moving"):
        f = [0, 0.125, 0.25, 0.5, 0.75, 1][col]
        if name == "phase":
            return [wave(kind, f, 24, 24, [0.5, 1, 2, 3.14][row-1], mask="1 0 0")]
        a = wave(kind, f, 28, 28, mask="1 0 0", onlywhenmoving=row in (2, 4))
        m = dict(name="movement", gravity="5 0 0")
        if row < 3:
            return [a]
        return [m, a] if row == 3 or col < 3 else [a, m]
    if name.startswith("low-"):
        f = [2.35619449, 2.35619449, 1.57079633, 3.14159265][row-1]
        a = wave(kind, f, FLOORS[col], 1, [0, 0, 1, -0.5][row-1])
        if row == 2:
            del a["scalemin"]
        return [a]
    if name.startswith("wave-"):
        return [wave(kind, FREQUENCIES[row-1], 0.2, 0.95, PHASES[col] if row != 4 else 0)]
    raise ValueError(name)


PHASES = [0, 0.1, 0.2, 0.3, 0.4, 0.5]
FLOORS = [0, 0.125, 0.25, 0.5, 0.75, 0.875]
FREQUENCIES = [0.25, 0.5, 1, 2.35619449]
CASES = {
    "blend-alpha": ("alpha", 128),
    "blend-size": ("size", 128),
    "blend-motion": ("position", 40),
    "moving": ("position", 32),
    "stack": ("position", 40),
    "phase": ("position", 40),
    "axes": ("position", 40),
    "low-alpha": ("alpha", 128),
    "low-size": ("size", 128),
    "wave-alpha": ("alpha", 96),
    "wave-size": ("size", 160),
}


def fixtures(folder):
    for name, (kind, size) in CASES.items():
        entries, objects = {}, []
        for i in range(30):
            row, col = divmod(i, 6)
            obj = particle(entries, 10+i, (100+210*col, 640-145*row))
            preset = entries[obj["particle"]]
            preset["emitter"][0].update(distancemin=0, distancemax=0)
            life = 10 if row else 4
            preset["initializer"][0].update(min=life, max=life)
            preset["initializer"][1].update(min=size, max=size)
            ops = operators(name, kind, row, col)
            preset["operator"] = [dict(id=10+j, **op) for j, op in enumerate(ops)]
            objects.append(obj)
        yield project(folder, name, (0, 0, 0), objects, entries)


# WE 2.9.74 at approximately 2 s. Motion entries are X offsets, except
# for axes which also checks Y. Scalar entries are gray levels or widths.
REFERENCE = {
    "blend-alpha": [[64, 64, 64, 127, 159, 178], [64, 159, 255, 255, 255, 255],
                    [255, 159, 64, 64, 64, 64], [16]*6],
    "blend-size": [[16, 16, 16, 32, 40, 44], [16, 40, 64, 64, 64, 64],
                   [64, 40, 16, 16, 16, 16], [4]*6],
    "blend-motion": [[32, 21, 12, 8, 6, 5], [12, 2, 0, 0, 0, 0],
                     [19, 30, 32, 32, 32, 32], [64]*6],
    "moving": [[0, 7, 13, 23, 28, 26], [0]*6, [10, 17, 23, 33, 38, 36], [10, 17, 23, 33, 38, 36]],
    "stack": [[0, 6, 12, 24, -12, -24], [24, 10, 24, 10, 24, 10], [24, 24, 10, 10, 10, 10], [0]*6],
    "phase": [[0, 6, 11, 17, 14, 3], [0, 6, 10, 12, 2, -17], [0, 6, 9, 2, -21, -40], [0, 5, 6, -11, -33, -22]],
    "axes": [[(24, 0)]*6, [(24, 10)]*6, [(34, 0)]*6, [(24, 0)]*6],
    "low-alpha": [[0, 32, 64, 127, 191, 223], [0]*6, [0, 32, 64, 127, 191, 223], [0, 32, 64, 127, 191, 223]],
    "low-size": [[0, 8, 16, 32, 48, 56], [52]*6, [0, 8, 16, 32, 48, 56], [0, 8, 16, 32, 48, 56]],
}


def read_frame(path, kind):
    image = Image.open(path).convert("L")
    if image.size != (1280, 720):
        raise SystemExit(f"Unexpected resolution {path}: {image.size}")
    result = []
    for i in range(30):
        row, col = divmod(i, 6)
        x, y = 100+210*col, 80+145*row
        if row == 0 or kind == "alpha":
            result.append(image.getpixel((x, y)))
            continue
        tile = image.crop((x-90, y-70, x+90, y+70))
        box = tile.point(lambda v: 255 if v > 127 else 0).getbbox()
        if kind == "size":
            result.append(box[2]-box[0] if box else 0)
        elif box:
            result.append(((box[0]+box[2])/2-90, 70-(box[1]+box[3])/2))
        else:
            result.append(None)
    return result


def matches(name, kind, row, col, value, start, at_two, legacy):
    if row == 0:
        return abs(value-(127.5 if at_two else 0)) <= 2
    if kind == "position":
        target = REFERENCE[name][row-1][col] if at_two else 0
        dx, dy = target if isinstance(target, tuple) else (target, 0)
        return value is not None and abs(value[0]-dx) <= 1 and abs(value[1]-dy) <= 1
    full = 255 if kind == "alpha" else CASES[name][1]/2
    tolerance = 2 if kind == "size" or legacy else 1
    # The legacy linear 8-bit intermediate rounds 16/255 down to 13/255
    # and 32/255 up to 34/255 when converted back to display RGB.
    if legacy and kind == "alpha" and name in ("blend-alpha", "low-alpha"):
        tolerance = 3
    if name.startswith("wave-"):
        # Eliminate the random per-sprite peak using its own initial sample.
        phase = col*0.1 if row != 4 else 0
        freq = FREQUENCIES[row-1]
        base = 0.2*full
        initial = 1+math.sin(freq*phase)
        current = 1+math.sin(freq*(phase+2))
        if not at_two:
            return base-tolerance <= value <= base+0.75*full*initial/2+tolerance
        return abs((value-base)*initial-(start-base)*current) <= tolerance*max(initial, current)
    if at_two:
        expected = REFERENCE[name][row-1][col]
    elif name.startswith("low-"):
        low = FLOORS[col] if row != 2 else (0 if kind == "alpha" else 0.8)
        fraction = [0.5, 0.5, 1, 0][row-1]
        return full*low-tolerance <= value <= full*(low+(1-low)*fraction)+tolerance
    else:
        expected = full*[1, 1, 0.25, 0.0625][row-1]
    return abs(value-expected) <= tolerance


def verify(root):
    errors, checks = [], 0
    for name, (kind, _) in CASES.items():
        for backend in ("graph", "legacy"):
            frames = ["t0", "t2"] if backend == "legacy" else ["t0", "t0-repeat", "t2"]
            for frame in frames:
                path = root / name / f"batch1_{frame}_{backend}.png"
                values = read_frame(path, kind)
                if frame == "t0":
                    initial = values
                for i, value in enumerate(values):
                    checks += 1
                    row, col = divmod(i, 6)
                    if not matches(name, kind, row, col, value, initial[i], frame == "t2", backend == "legacy"):
                        errors.append(f"{name}/{frame}_{backend} ({row}, {col}) got {value}, initial {initial[i]}")
                    elif frame == "t0-repeat" and value != initial[i]:
                        errors.append(f"{name} reset changed tile {i} from {initial[i]} to {value}")
    print(f"{checks-len(errors)}/{checks} P7 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p7-")
