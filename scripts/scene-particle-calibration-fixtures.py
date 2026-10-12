"""Generate original, deterministic GPU probes; never edits wallpaper resources.

Usage: python3 scripts/scene-particle-calibration-fixtures.py --out /absolute/new-dir
Compare shared/separate normal roles and front/back tilt PNGs byte-for-byte.
The compressed-axis probe's centre at 1280x720 should be (138,64,133), +/-2.
This expectation derives from the supplied normal shader contract, not a
Wallpaper Engine screenshot; it is a semantic test, not Native acceptance.
"""
import argparse
import json
from pathlib import Path
import struct
import zlib


def png(width, height, pixels):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    rows = b''.join(b'\0' + pixels[y*width*4:(y+1)*width*4] for y in range(height))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>2I5B', width, height, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')


def tex(width, height, payload, texture_format=0):
    return (b'TEXV0005\0TEXI0002\0' + struct.pack('<6I', texture_format, 0, width, height, 0, 0)
            + bytes(4) + b'TEXB0003\0' + struct.pack('<8I', 1, 0, 0, width, height, 0, 0, len(payload)) + payload)


def fixture(root, name):
    entries = {}
    def doc(path, value):
        entries[path] = json.dumps(value, separators=(',', ':')).encode()
    gradient = bytes(channel for y in range(180) for x in range(320)
                     for channel in (x*255//319, 64, y*255//179, 255))
    entries['materials/background.tex'] = tex(320, 180, png(320, 180, gradient))
    doc('materials/background.json', {'passes': [{'shader': 'genericimage2', 'blending': 'normal', 'textures': ['background']}]})
    doc('models/background.json', {'material': 'materials/background.json', 'size': '320 180'})
    textures = ['sprite']
    sprite = (bytes((128, 128, 128, 128)) if name.startswith('normal-role')
              else bytes((0, 255, 0, 255)) if name.startswith('tilt') else bytes((255, 255, 255, 255)))
    entries['materials/sprite.tex'] = tex(64, 64, png(64, 64, sprite*4096))
    if name.startswith('normal-role'):
        entries['materials/normal.tex'] = entries['materials/sprite.tex']
        textures.append('sprite' if name.endswith('shared') else 'normal')
    if name == 'normal-compressed-axis':
        # BC3: A=128, RGB565=(255,130,0); R is the displacement mask.
        block = bytes((128, 128)) + bytes(6) + struct.pack('<HHI', 0xfc00, 0xfc00, 0)
        entries['materials/normal.tex'] = tex(64, 64, block*256, 4)
        textures.append('normal')
    doc('materials/particle.json', {'passes': [{'shader': 'genericparticle', 'blending': 'normal', 'combos': {'REFRACT': 1},
        'textures': textures, 'constantshadervalues': {'ui_editor_properties_refract_amount': 1}}]})
    tilt = '3.141592653589793 0 0' if name == 'tilt-back' else '0 0 0'
    doc('particles/probe.json', {'material': 'materials/particle.json', 'maxcount': 1, 'starttime': 2,
        'emitter': [{'name': 'boxrandom', 'rate': 1, 'min': '0 0 0', 'max': '0 0 0'}],
        'initializer': [{'name': 'lifetimerandom', 'min': 8, 'max': 8}, {'name': 'sizerandom', 'min': 80, 'max': 80},
            {'name': 'alpharandom', 'min': 1, 'max': 1}, {'name': 'rotationrandom', 'min': tilt, 'max': tilt}],
        'operator': [{'name': 'movement'}], 'renderer': [{'name': 'sprite'}]})
    doc('scene.json', {'general': {'orthogonalprojection': {'width': 320, 'height': 180}}, 'objects': [
        {'id': 'background', 'image': 'models/background.json', 'origin': '160 90 0', 'size': '320 180'},
        {'id': 'probe', 'particle': 'particles/probe.json', 'origin': '160 90 0'}]})
    header = struct.pack('<i', 8) + b'PKGV0024' + struct.pack('<i', len(entries))
    offset = 0
    for path, data in entries.items():
        encoded = path.encode()
        header += struct.pack('<i', len(encoded)) + encoded + struct.pack('<ii', offset, len(data))
        offset += len(data)
    target = root/name
    target.mkdir()
    (target/'scene.pkg').write_bytes(header + b''.join(entries.values()))
    (target/'project.json').write_text(json.dumps({'type': 'scene', 'title': name, 'file': 'scene.json', 'workshopid': name}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', required=True, type=Path)
    root = parser.parse_args().out
    if not root.is_absolute() or (root.exists() and any(root.iterdir())):
        parser.error('--out must be an absolute empty directory')
    root.mkdir(parents=True, exist_ok=True)
    for name in ['normal-role-shared', 'normal-role-separate', 'tilt-front', 'tilt-back', 'normal-compressed-axis']:
        fixture(root, name)
    print(root)
