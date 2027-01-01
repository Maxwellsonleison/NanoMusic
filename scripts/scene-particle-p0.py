"""Deterministic P0 GPU regression, calibrated against Wallpaper Engine 2.9.74.

Run from the repository root with Python 3, Pillow and the Tauri dev toolchain.
The synthetic projects contain only generated solid textures. For another
renderer, use --generate-only and then --verify <capture root>.
"""
from PIL import Image
from scene_gpu import particle, project, run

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
    run(fixtures, verify, "nano-p0-")
