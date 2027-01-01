"""Calibrated sprite opacity and RGB ramps. See docs/scene-p6-regression.md."""
from PIL import Image

from scene_gpu import particle, project, run


def fade(incoming, outgoing):
    return dict(name="alphafade", fadeintime=incoming, fadeouttime=outgoing)


def alpha(a, b, start=0, end=1):
    return dict(name="alphachange", startvalue=a, endvalue=b, starttime=start, endtime=end)


def color(a, b, start=0, end=1):
    return dict(name="colorchange", startvalue=a, endvalue=b, starttime=start, endtime=end)


def fixtures(folder):
    clock = [alpha(0, 1)]

    def group(name, rows, opacity=1, tint="255 255 255", lives=(10, 6, 4.8, 4, 3.2, 2.5)):
        entries, objects = {}, []
        for row, operators in enumerate([clock, *rows]):
            for col, life in enumerate(lives):
                obj = particle(entries, 10+row*6+col, (100+210*col, 640-145*row), alpha=opacity, color=tint)
                preset = entries[obj["particle"]]
                preset["emitter"][0].update(distancemin=0, distancemax=0)
                preset["initializer"][0].update(min=life, max=life)
                preset["operator"] = [dict(id=10+j, **op) for j, op in enumerate(operators)]
                objects.append(obj)
        return project(folder, name, (0, 0, 0), objects, entries)

    yield group("alpha", [
        [alpha(0, 1), alpha(1, 0)],
        [alpha(0.5, 0.5), alpha(0.5, 0.5)],
        [fade(0.2, 0.7), alpha(1, 0)],
        [alpha(1, 0), fade(0.2, 0.7)],
    ])
    yield group("windows", [
        [alpha(0.9, 0.6), alpha(0.5, 0.8), alpha(0.5, 1)],
        [dict(name="alphachange")],
        [alpha(0, 1, 0.25, 0.75), alpha(1, 0, 0.25, 0.75)],
        [alpha(0, 1, 0.1, 0.4), alpha(1, 0, 0.5, 0.9)],
    ])
    yield group("opacity", [
        [alpha(10, 0)],
        [alpha(0.2, 0.2), alpha(5, 5)],
        [alpha(1, 0), alpha(3, 3)],
        [alpha(1, 0, 0.2, 0.8)],
    ], opacity=0.1)
    yield group("fades", [
        [fade(0.6, 0.7), fade(0.4, 0.5)],
        [fade(0.3, 0.8), fade(0.3, 0.8)],
        [fade(0.5, 0.5), alpha(0, 1), fade(0.5, 0.5)],
        [fade(0.1, 0.9), fade(0.25, 0.75), fade(0.5, 0.5)],
    ])
    # Low initial opacity exposes the portions of the overlap above 1.0.
    for name, opacity, positions in [
        ("overlap", 0.125, (0.21, 0.26, 0.31, 0.36, 0.41, 0.46)),
        ("edges", 0.125, (0.09, 0.16, 0.23, 0.38, 0.44, 0.62)),
        ("bright", 1, (0.15, 0.27, 0.32, 0.37, 0.42, 0.54)),
    ]:
        yield group(name, [
            [fade(0.6, 0.1)], [fade(0.5, 0.01)], [fade(0.8, 0.2)],
            [fade(1, 0) if name == "bright" else fade(0.9, 0.1)],
        ], opacity=opacity, lives=[2/p for p in positions])
    yield group("color", [
        [color("1 0 0", "0 0 1")],
        [color("255 0 0", "0 0 255")],
        [color("0.8 0.3 0.1", "0.8 0.3 0.1"), color("0.5 1 0", "0.5 1 0")],
        [dict(name="colorchange")],
    ])
    yield group("tint", [
        [color("0.8 0.3 0.1", "0.3 0.6 0.7")],
        [color("1 0 0", "0 0 1"), color("0 0 1", "1 0 0")],
        [dict(name="colorchange", endvalue="1 0 0")],
        [dict(name="colorchange", startvalue="0 0 1")],
    ], tint="128 192 64")
    yield group("gain", [
        [color("4 0 2", "0 4 1")],
        [color("10 0 0", "0 10 0")],
        [color("0.5 1 1", "1 0 0", 0.25, 0.75), color("1 1 0.5", "1 0 1")],
        [color("0.75 1 1", "0.75 1 1"), color("0.5 0.5 1", "0.5 0.5 1"), color("1 0.5 0.5", "1 0.5 0.5")],
    ], tint="32 32 32")


# Each starting row is uniform. Black is the default for rising ramps.
INITIAL = {
    "alpha": [0, 0, 64, 0, 0],
    "windows": [0, 57, 255, 0, 0],
    "opacity": [0, 255, 26, 77, 26],
    "color": [0, "ff0000", "ff0000", "664d00", 255],
    "tint": [0, "663a06", 0, "80c040", "000040"],
    "gain": [0, "800040", "ff0000", "102010", "0c0810"],
}

# WE 2.9.74 near t=2 seconds, sampled at sprite centers. Values are
# either grayscale intensities or hex RGB in row-major order.
REFERENCE = {
    "alpha": [
        [51, 86, 107, 128, 161, 206],
        [41, 57, 62, 64, 59, 40],
        [64, 64, 64, 64, 64, 64],
        [204, 169, 148, 126, 94, 32],
        [204, 169, 148, 126, 94, 32],
    ],
    "color": [
        [51, 85, 106, 127, 159, 204],
        ["cc0033", "aa0055", "95006a", "7f007f", "60009f", "3300cc"],
        ["ff00ff", "ff00ff", "ff00ff", "ff00ff", "ff00ff", "ff00ff"],
        ["664c00", "664c00", "664c00", "664c00", "664c00", "664c00"],
        [204, 170, 149, 127, 96, 51],
    ],
    "tint": [
        ["1a260d", "2b4015", "36511b", "406020", "507828", "679a33"],
        ["5a450e", "514d13", "4c5216", "46571a", "3e5e1f", "336825"],
        ["15000a", "1d000e", "1f0010", "200010", "1e000f", "14000a"],
        ["809933", "80802b", "807025", "805f20", "804718", "80250c"],
        ["000033", "00002b", "000025", "000020", "000018", "00000c"],
    ],
    "windows": [
        [51, 85, 107, 128, 160, 205],
        [72, 82, 88, 93, 102, 112],
        [204, 170, 148, 127, 95, 50],
        [0, 36, 57, 64, 47, 0],
        [86, 200, 255, 254, 174, 62],
    ],
    "gain": [
        [6, 11, 13, 16, 20, 25],
        ["661a3a", "552b35", "4b3533", "404030", "30502c", "1a6626"],
        ["ff4000", "d66a00", "bb8500", "a0a000", "78c700", "41ff00"],
        ["101a13", "131212", "150c0f", "18080c", "1c0307", "200000"],
        ["0c0810", "0c0810", "0c0810", "0c0810", "0c0810", "0c0810"],
    ],
    "fades": [
        [51, 85, 106, 128, 160, 204],
        [43, 118, 177, 212, 191, 67],
        [114, 255, 255, 255, 255, 252],
        [8, 38, 74, 127, 89, 32],
        [82, 170, 213, 255, 191, 81],
    ],
    "overlap": [
        [7, 8, 10, 12, 13, 15],
        [61, 55, 25, 24, 22, 28],
        [56, 24, 24, 24, 27, 30],
        [63, 60, 56, 60, 24, 24],
        [30, 53, 61, 63, 60, 19],
    ],
    "bright": [
        [38, 69, 81, 94, 107, 137],
        [255, 255, 201, 191, 183, 230],
        [255, 190, 175, 190, 214, 119],
        [48, 255, 255, 255, 191, 191],
        [217, 255, 255, 255, 255, 255],
    ],
    "opacity": [
        [5, 8, 11, 13, 16, 20],
        [204, 170, 149, 127, 95, 51],
        [25, 25, 25, 25, 25, 25],
        [61, 51, 45, 38, 29, 15],
        [25, 20, 16, 13, 7, 0],
    ],
    "edges": [
        [3, 5, 7, 12, 14, 20],
        [5, 60, 56, 22, 24, 13],
        [31, 63, 60, 28, 30, 12],
        [4, 6, 61, 61, 24, 62],
        [3, 32, 55, 64, 63, 61],
    ],
}


def legacy_level(level):
    # The legacy path stores linear light in an 8-bit target before display.
    # Its first nonzero display codes are 13, 22 and 28, not 1, 2 and 3.
    s = level / 255
    linear = s / 12.92 if s <= 0.04045 else ((s+0.055)/1.055)**2.4
    q = round(255*linear) / 255
    return round(255*(12.92*q if q <= 0.0031308 else 1.055*q**(1/2.4)-0.055))


def matches(actual, expected, legacy):
    if not legacy:
        return abs(actual-expected) <= 3
    # Quantize the ends of the same sampling interval. Allow one display
    # code for the shader transfer function's rounding.
    lo = legacy_level(max(0, expected-3))
    hi = legacy_level(min(255, expected+3))
    return lo-1 <= actual <= hi+1


def verify(root):
    checks, errors = 0, []
    for name, rows in REFERENCE.items():
        for frame in ("t0_graph", "t0-repeat_graph", "t2_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("RGB")
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            for row, levels in enumerate(rows):
                for col, value in enumerate(levels):
                    if frame.startswith("t0"):
                        value = INITIAL.get(name, [0]*5)[row]
                    expected = (value,)*3 if isinstance(value, int) else tuple(bytes.fromhex(value))
                    actual = image.getpixel((100+210*col, 80+145*row))
                    checks += 1
                    if not all(matches(a, b, frame.endswith("legacy")) for a, b in zip(actual, expected)):
                        errors.append(f"{name}/{frame} ({row}, {col}): {actual} expected {expected}")
    print(f"{checks-len(errors)}/{checks} P6 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p6-")
