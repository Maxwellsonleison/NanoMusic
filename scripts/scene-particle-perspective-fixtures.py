"""Original colour/depth GPU probes; not Native visual baselines.

At 1280x720, with a 2000-square design and 90 degree camera, near red,
plane green and far blue centres are approximately X=256,640,736 at Y=360.
Their projected square widths are approximately 51,26,13 pixels. Magenta
behind the eye must be clipped. Flat probes must ignore the same Z offsets.
"""
import argparse
import json
import struct
from pathlib import Path
from importlib.util import spec_from_file_location, module_from_spec

spec = spec_from_file_location('calibration', Path(__file__).with_name('scene-particle-calibration-fixtures.py'))
calibration = module_from_spec(spec)
spec.loader.exec_module(calibration)


def fixture(root, name, perspective):
    entries = {}
    def doc(path, value):
        entries[path] = json.dumps(value, separators=(',', ':')).encode()
    entries['materials/background.tex'] = calibration.tex(8, 8, calibration.png(8, 8, bytes((0, 0, 0, 255))*64))
    entries['materials/sprite.tex'] = calibration.tex(8, 8, calibration.png(8, 8, bytes((255, 255, 255, 255))*64))
    doc('materials/background.json', {'passes': [{'shader': 'genericimage2', 'textures': ['background']}]})
    doc('models/background.json', {'material': 'materials/background.json', 'size': '2000 2000'})
    doc('materials/particle.json', {'passes': [{'shader': 'genericparticle', 'textures': ['sprite'], 'blending': 'normal'}]})
    objects = [{'id': 'background', 'image': 'models/background.json', 'origin': '1000 1000 0', 'size': '2000 2000'}]
    for tag, x, z, colour in [('near', -300, 500, '255 0 0'), ('plane', 0, 0, '0 255 0'),
                               ('far', 300, -1000, '0 0 255'), ('behind', -500, 1100, '255 0 255')]:
        doc(f'particles/{tag}.json', {'material': 'materials/particle.json', 'flags': 4 if perspective else 0,
            'maxcount': 1, 'emitter': [{'name': 'boxrandom', 'rate': 0, 'instantaneous': 1, 'min': f'{x} 0 {z}', 'max': f'{x} 0 {z}'}],
            'initializer': [{'name': 'lifetimerandom', 'min': 20, 'max': 20}, {'name': 'sizerandom', 'min': 40, 'max': 40},
                {'name': 'colorrandom', 'min': colour, 'max': colour}], 'operator': [], 'renderer': [{'name': 'sprite'}]})
        objects.append({'id': tag, 'particle': f'particles/{tag}.json', 'origin': '1000 1000 0'})
    doc('scene.json', {'general': {'orthogonalprojection': {'width': 2000, 'height': 2000},
        'perspectiveoverridefov': 90, 'nearz': 0.01, 'farz': 10000, 'clearcolor': '0 0 0'}, 'objects': objects})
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
    fixture(root, 'perspective-depth', True)
    fixture(root, 'flat-depth', False)
    print(root)
