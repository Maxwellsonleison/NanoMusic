"""Original GPU probes for emission/lifetime and the Movement operator.

Generate into an absolute empty --out directory, then scene:graph:capture.
At t=1 finite-burst contains three particles; at t=5/10 it contains none.
Sparse-emitter (2/s, lifetime .4) must never grow above one active particle.
No-movement remains centred despite its velocity initializer. At 1280x720,
wide-refraction expects centre (140,64,127), tall-refraction (128,64,140),
+/-2: screen displacement is converted into the cover-cropped design UV.
These fixtures
verify semantics and are not Wallpaper Engine Native visual baselines.
"""
import argparse
import json
from pathlib import Path
import struct
from importlib.util import spec_from_file_location, module_from_spec

spec = spec_from_file_location('calibration', Path(__file__).with_name('scene-particle-calibration-fixtures.py'))
calibration = module_from_spec(spec)
spec.loader.exec_module(calibration)


def fixture(root, name):
    entries = {}
    wide = name in ['wide-refraction', 'tall-refraction']
    design_width = 640 if name == 'wide-refraction' else 320
    design_height = 360 if name == 'tall-refraction' else 180
    def doc(path, value):
        entries[path] = json.dumps(value, separators=(',', ':')).encode()
    pixels = bytes(channel for y in range(design_height) for x in range(design_width) for channel in (x*255//(design_width-1), 64, y*255//(design_height-1), 255)) if wide else bytes((0, 0, 0, 255))*320*180
    entries['materials/background.tex'] = calibration.tex(design_width, design_height, calibration.png(design_width, design_height, pixels))
    entries['materials/sprite.tex'] = calibration.tex(8, 8, calibration.png(8, 8, (bytes((255, 255, 255, 255)) if wide else bytes((0, 255, 0, 255)))*64))
    doc('materials/background.json', {'passes': [{'shader': 'genericimage2', 'textures': ['background']}]})
    doc('models/background.json', {'material': 'materials/background.json', 'size': f'{design_width} {design_height}'})
    material = {'shader': 'genericparticle', 'blending': 'normal', 'textures': ['sprite']}
    if wide:
        entries['materials/normal.tex'] = calibration.tex(8, 8, calibration.png(8, 8, (bytes((255, 255, 0, 128)) if name == 'tall-refraction' else bytes((255, 128, 0, 255)))*64))
        material.update({'textures': ['sprite', 'normal'], 'combos': {'REFRACT': 1}, 'constantshadervalues': {'ui_editor_properties_refract_amount': .1}})
    doc('materials/particle.json', {'passes': [material]})
    emitter = {'name': 'boxrandom', 'min': '0 0 0', 'max': '0 0 0', 'rate': 2 if name == 'sparse-emitter' else 0,
               'instantaneous': 0 if name == 'sparse-emitter' else 1 if wide else 3}
    lifetime = .4 if name == 'sparse-emitter' else 2 if name == 'finite-burst' else 20
    doc('particles/probe.json', {'material': 'materials/particle.json', 'maxcount': 30, 'emitter': [emitter],
        'initializer': [{'name': 'lifetimerandom', 'min': lifetime, 'max': lifetime},
            {'name': 'sizerandom', 'min': 60 if wide else 20, 'max': 60 if wide else 20},
            {'name': 'velocityrandom', 'min': '0 0 0' if wide else '100 0 0', 'max': '0 0 0' if wide else '100 0 0'}],
        'operator': [] if name == 'no-movement' else [{'name': 'movement'}], 'renderer': [{'name': 'sprite'}]})
    doc('scene.json', {'general': {'orthogonalprojection': {'width': design_width, 'height': design_height}, 'clearcolor': '0 0 0'}, 'objects': [
        {'id': 'background', 'image': 'models/background.json', 'origin': f'{design_width/2} {design_height/2} 0', 'size': f'{design_width} {design_height}'},
        {'id': 'probe', 'particle': 'particles/probe.json', 'origin': f'{design_width/2} {design_height/2} 0'}]})
    header = struct.pack('<i', 8) + b'PKGV0024' + struct.pack('<i', len(entries)); offset = 0
    for path, data in entries.items():
        encoded = path.encode(); header += struct.pack('<i', len(encoded)) + encoded + struct.pack('<ii', offset, len(data)); offset += len(data)
    target = root/name; target.mkdir()
    (target/'scene.pkg').write_bytes(header + b''.join(entries.values()))
    (target/'project.json').write_text(json.dumps({'type': 'scene', 'title': name, 'file': 'scene.json', 'workshopid': name}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('--out', required=True, type=Path)
    root = parser.parse_args().out
    if not root.is_absolute() or (root.exists() and any(root.iterdir())):
        parser.error('--out must be an absolute empty directory')
    root.mkdir(parents=True, exist_ok=True)
    for name in ['finite-burst', 'sparse-emitter', 'no-movement', 'wide-refraction', 'tall-refraction']:
        fixture(root, name)
    print(root)
