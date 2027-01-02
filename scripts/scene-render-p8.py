"""Display-space color and coverage on the primary graph renderer."""
import math

from PIL import Image, ImageDraw

from scene_gpu import image_texture, project, run, texture


def pulse(i, phase=math.pi/2, combo=None, mask=None, **overrides):
    values = dict(speed=0, phase=phase, amount=1, bounds="0 1", power=1,
                  noiseamount=0, noisespeed=0.5, tinthigh="1 0.25 0.5", tintlow="0.25 0.5 1")
    values.update(overrides)
    stage = dict(id=200+i, constantshadervalues=values)
    if combo:
        stage["combos"] = combo
    if mask:
        stage["textures"] = [None, None, mask]
    return dict(id=100+i, file="effects/pulse/effect.json", passes=[stage])


def opacity(i, alpha, mask=None):
    stage = dict(id=400+i, constantshadervalues=dict(alpha=alpha))
    if mask:
        stage["textures"] = [None, mask]
    return dict(id=300+i, file="effects/opacity/effect.json", passes=[stage])


def effects(name, i):
    row, col = divmod(i, 4)
    phase = [0, math.pi/3, math.pi/2, math.pi][col]
    flags = dict(PULSECOLOR=int(row != 1), PULSEALPHA=int(row != 0))
    if name == "normal":
        return [pulse(i, phase, dict(flags, BLENDMODE=0))]
    if name == "default":
        return [pulse(i, phase, flags if row else None)]
    if name == "masks":
        mask = [None, "white", "gray", "split"][col]
        if not row:
            return [opacity(i, 0.5, mask)]
        return [pulse(i, combo=dict(PULSEALPHA=int(row == 2)), mask=mask)]
    if name == "backdrop":
        mask = [None, "black", "gray", "split"][col]
        if not row:
            return [opacity(i, 0.35, mask)]
        if row == 1:
            return [pulse(i, combo=dict(PULSEALPHA=1, PULSECOLOR=0), mask=mask)]
        return [pulse(i, combo=dict(PULSEALPHA=1, BLENDMODE=0), mask=mask), opacity(i, 0.7)]
    if name == "order":
        combo = dict(PULSEALPHA=int(row == 2), PULSECOLOR=1, BLENDMODE=[0, 2, 7, 9][col])
        a, b = pulse(i, combo=combo), opacity(i, 0.6, "split")
        return [[a], [b, a], [a, b]][row]
    if name == "curves":
        combo = dict(PULSEALPHA=int(row == 2), BLENDMODE=0)
        return [pulse(i, [0, math.pi/3, math.pi/2, 2*math.pi/3][col], combo,
                      amount=0.8, power=[0.5, 2, 1][row], bounds="0.1 0.85")]
    if name == "motion":
        return [pulse(i, 0, dict(BLENDMODE=0, **flags), speed=col*math.pi/2)]
    raise ValueError(name)


def fixtures(folder):
    image = Image.new("RGBA", (192, 192), (192, 128, 64, 255))
    split = Image.new("RGBA", (128, 128), "black")
    ImageDraw.Draw(split).rectangle((0, 0, 127, 63), fill="white")
    for name in REFERENCE:
        objects = []
        for i in range(12):
            row, col = divmod(i, 4)
            objects.append(dict(id=2+i, image="models/test.json", size="192 192",
                                origin=f"{160+320*col} {600-240*row} 0", effects=effects(name, i)))
        bg = (32, 80, 144) if name in ("backdrop", "order", "curves") else (0, 0, 0)
        yield project(folder, name, bg, objects, {
            "materials/test.tex": image_texture(image),
            "materials/test.json": dict(passes=[dict(shader="genericimage4", textures=["test"],
                blending="translucent", depthtest="disabled", depthwrite="disabled", cullmode="nocull")]),
            "models/test.json": dict(autosize=True, material="materials/test.json"),
            "materials/black.tex": texture((0, 0, 0)),
            "materials/white.tex": texture((255, 255, 255)),
            "materials/gray.tex": texture((128, 128, 128)),
            "materials/split.tex": image_texture(split),
        })


# Native WE 2.9.74 samples above the horizontal center of each tile,
# with overrides below the boundary for the half-white masks.
REFERENCE = {
    "normal": "304040 463b3b 783030 c02020 000000 1e140a 604020 c08040 000000 0b0909 3c1818 c02020",
    "default": "304040 4e4545 905050 f06060 000000 1e140a 604020 c08040 000000 0c0b0b 482828 f06060",
    "masks": "604020 604020 302010 604020 905050 905050 a86848 905050 482828 482828 7e4e36 482828",
    "backdrop": "586174 205090 3c5882 586174 706868 c08040 987454 706868 3f456e 907258 615462 3f456e",
    "order": "783030 2a2424 7e4c4c 905050 553d56 26364f 584e67 63506a 3a4673 234370 3c4f7c 41507d",
    "curves": "304040 5a3737 8f2b2b ae2424 304040 314040 4c3a3a 832d2d 205090 224e89 434367 803241",
    "motion": "304040 c02020 304040 c02020 000000 c08040 000000 c08040 000000 c02020 000000 c02020",
}
BOTTOM = {
    "masks": {3: "000000", 7: "c08040", 11: "c08040"},
    "backdrop": {3: "205090", 7: "c08040", 11: "907258"},
    "order": {i: "205090" for i in range(4, 12)},
}


def verify(root):
    checks, errors = 0, []
    for name, levels in REFERENCE.items():
        for frame in ("t0_graph", "t0-repeat_graph", "t2_graph"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("RGB")
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            for i, level in enumerate(levels.split()):
                row, col = divmod(i, 4)
                if name == "motion" and frame.startswith("t0"):
                    level = levels.split()[row*4]
                for dy in (-36, 36):
                    expected = BOTTOM.get(name, {}).get(i, level) if dy > 0 else level
                    rgb = image.getpixel((160+320*col, 120+240*row+dy))
                    checks += 1
                    if max(abs(a-b) for a, b in zip(rgb, bytes.fromhex(expected))) > 2:
                        errors.append(f"{name}/{frame} tile {i} y{dy:+}: {rgb} expected #{expected}")
    print(f"{checks-len(errors)}/{checks} P8 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p8-")
