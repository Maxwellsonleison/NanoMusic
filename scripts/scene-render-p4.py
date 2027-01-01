"""Compare displacement and hover behavior to native 1280x720 captures."""
from PIL import Image, ImageDraw
from scene_gpu import image_texture, project, run, texture

# Local bounds (left, top, right exclusive, bottom exclusive) read from the
# native preview. Every layer starts with the same centered 56px square.
STILL = (100, 100, 156, 156)
SWAY = (100, 96, 156, 152)
RIPPLE = (85, 85, 141, 141)
PHASE = [(100, 96, 156, 156), (83, 98, 142, 155), (95, 100, 173, 158), (111, 100, 159, 156)]
EXPECTED = {
    "masks": [SWAY, SWAY, STILL, STILL, RIPPLE, RIPPLE, STILL, STILL],
    "clamp": PHASE + [(85, 85, 156, 156), RIPPLE, (115, 115, 171, 171), (85, 85, 156, 156)],
    "repeat": PHASE + [(85, 85, 156, 156), RIPPLE, (100, 115, 171, 156), (85, 85, 156, 156)],
    "hover": [None] * 4 + [(114, 114, 142, 142), (86, 86, 170, 170), (72, 72, 184, 184), STILL],
}

HOVER = """'use strict';
 import * as WEMath from 'WEMath';
 export var scriptProperties=createScriptProperties()
 .addSlider({name:'hoScale',label:'Hover',value:1.5,min:0.1,max:2})
 .addSlider({name:'speed',label:'Speed',value:100,min:1,max:100}).finish();
 let initScale,newScale,hover=HOVER,speed;
 export function init(value){initScale=value;return value;}
 export function cursorEnter(event){hover=true;}
 export function cursorLeave(event){hover=false;}
 export function applyUserProperties(changedUserProperties){
  if(scriptProperties.hoScale!=undefined){
   newScale = new Vec3(initScale.multiply(scriptProperties.hoScale));
   speed = scriptProperties.speed / 100;
  }
 }
 export function update(value){
  if (hover) value=new Vec3(WEMath.mix(value.x,newScale.x,speed),WEMath.mix(value.y,newScale.y,speed),WEMath.mix(value.z,newScale.z,speed));
  else value=new Vec3(WEMath.mix(value.x,initScale.x,speed),WEMath.mix(value.y,initScale.y,speed),WEMath.mix(value.z,initScale.z,speed));
  return value;
 }"""


def split_texture(top, bottom, clamp=True):
    image = Image.new("RGBA", (128, 128), (*bottom, 255))
    ImageDraw.Draw(image).rectangle((0, 0, 127, 63), fill=(*top, 255))
    return image_texture(image, clamp=clamp)


def displacement(i, variant):
    row, column = divmod(i, 4)
    name = "waterripple" if row else "foliagesway"
    if row:
        values = dict(animationspeed=0, scrollspeed=0, scale=1, scrolldirection=0, ratio=1, ripplestrength=.32)
    else:
        values = dict(speeduv=0, strength=1, phase=0, power=1, scale=.05, ratio=2, scrolldirection=0)
    stage = dict(id=20+i, constantshadervalues=values)
    if variant == "masks":
        mask = [None, "white", "black", None][column]
        if row or mask:
            stage["textures"] = [None, mask] + (["normal"] if row else [])
        if column == 3:
            values["ripplestrength" if row else "strength"] = 0
    else:
        mask = "half" if column == 0 else None
        if row:
            stage["textures"] = [None, mask, "bi" if column else "normal"]
            values["scale"] = [1, .5, 1.5, .65][column]
        else:
            stage["textures"] = [None, mask, "black"]
            if column:
                values.update(phase=.25*column, ratio=.3)
    if mask:
        stage["combos"] = {"MASK": 1}
    return dict(id=60+i, file=f"effects/{name}/effect.json", passes=[stage])


def fixtures(folder):
    image = Image.new("RGBA", (256, 256), "black")
    ImageDraw.Draw(image).rectangle((100, 100, 155, 155), fill="white")
    for name in EXPECTED:
        objects = []
        for i in range(4 if name == "hover" else 8):
            row, col = divmod(i, 4)
            obj = dict(id=2+i, image="models/test.json", size="256 256")
            if name == "hover":
                # Choose a deterministic initial state. Pointer transitions
                # are tested separately in sceneScriptCore.test.ts.
                obj["origin"] = f"{160+320*col} 180 0"
                obj["scale"] = dict(value="1 1 1", script=HOVER.replace("HOVER", "true" if i < 3 else "false"),
                                    scriptproperties=dict(hoScale=[.5, 1.5, 2, 2][i], speed=100))
            else:
                obj["origin"] = f"{160+320*col} {540-360*row} 0"
                obj["effects"] = [displacement(i, name)]
            objects.append(obj)
        yield project(folder, name, (0, 0, 0), objects, {
            "materials/test.tex": image_texture(image),
            "materials/test.json": dict(passes=[dict(shader="genericimage4", textures=["test"],
                blending="translucent", depthtest="disabled", depthwrite="disabled", cullmode="nocull")]),
            "models/test.json": dict(autosize=True, material="materials/test.json"),
            "materials/normal.tex": texture((192, 192, 255)),
            "materials/black.tex": texture((0, 0, 0)),
            "materials/white.tex": texture((255, 255, 255)),
            "materials/half.tex": split_texture((255, 255, 255), (0, 0, 0)),
            "materials/bi.tex": split_texture((192, 192, 255), (64, 64, 255), clamp=name != "repeat"),
        })


def verify(root):
    errors, checks = [], 0
    for name, bounds in EXPECTED.items():
        for frame in ("t0_graph", "t0-repeat_graph", "t2_graph", "t0_legacy", "t2_legacy"):
            path = root / name / f"batch1_{frame}.png"
            image = Image.open(path).convert("L")
            if image.size != (1280, 720):
                raise SystemExit(f"Unexpected resolution {path}: {image.size}")
            binary = image.point(lambda v: 255 if v > 127 else 0)
            for i, expected in enumerate(bounds):
                if expected is None:
                    continue
                row, col = divmod(i, 4)
                x, y = 32+320*col, 52+360*row
                actual = binary.crop((x, y, x+256, y+256)).getbbox()
                for edge, value in enumerate(expected):
                    checks += 1
                    if not actual or abs(actual[edge]-value) > 1:
                        errors.append(f"{name}/{frame} layer {i}, edge {edge}: {actual} expected {expected}")
    print(f"{checks-len(errors)}/{checks} P4 GPU checks passed")
    if errors:
        raise SystemExit("\n".join(errors[:25]))


if __name__ == "__main__":
    run(fixtures, verify, "nano-p4-")
