"""Original GPU probes for visible text colour and the raw WPE text sampler.

Generate into an absolute empty --out directory, then use scene:graph:capture.
At 1280x720, direct-text's opaque glyphs must be (52,52,52), +/-1.
raw-text-sampler must contain green glyphs and no red pixels: its shader checks
that raw sampler bytes remain 52/255. These are semantic probes, not Native
visual references. No user's wallpaper files are read or modified.
"""
import argparse
import json
from pathlib import Path
import struct
import zlib


def fixture(root, name):
    entries = {}

    def doc(path, value):
        entries[path] = json.dumps(value, separators=(',', ':')).encode()

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>2I5B', 320, 180, 8, 6, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress((b'\0' + bytes((0, 0, 0, 255)) * 320) * 180)) + chunk(b'IEND', b''))
    entries['materials/background.tex'] = (b'TEXV0005\0TEXI0002\0' + struct.pack('<6I', 0, 0, 320, 180, 0, 0)
        + bytes(4) + b'TEXB0003\0' + struct.pack('<8I', 1, 0, 0, 320, 180, 0, 0, len(png)) + png)
    doc('materials/background.json', {'passes': [{'shader': 'genericimage2', 'blending': 'normal', 'textures': ['background']}]})
    doc('models/background.json', {'material': 'materials/background.json', 'size': '320 180'})

    text = {'id': 'text', 'text': {'value': 'MMMM'}, 'pointsize': 32, 'horizontalalign': 'center',
            'origin': '160 90 0', 'size': '300 100',
            'color': '0.203921568627451 0.203921568627451 0.203921568627451'}
    objects = [{'id': 'background', 'image': 'models/background.json', 'origin': '160 90 0', 'size': '320 180'}, text]
    if name == 'raw-text-sampler':
        text['visible'] = False
        doc('materials/probe.json', {'passes': [{'shader': 'genericimage2',
            'blending': 'normal', 'textures': ['background']}]})
        doc('materials/probe-effect.json', {'passes': [{'shader': 'workshop/textprobe',
            'blending': 'disabled', 'textures': ['background', '_rt_imageLayerComposite_text_a']}]})
        doc('effects/textprobe/effect.json', {'passes': [{'material': 'materials/probe-effect.json'}]})
        doc('models/probe.json', {'material': 'materials/probe.json', 'size': '300 100'})
        entries['shaders/workshop/textprobe.vert'] = b'''
attribute vec3 a_Position;
attribute vec2 a_TexCoord;
uniform mat4 g_ModelViewProjectionMatrix;
varying vec2 v_TexCoord;
void main() { v_TexCoord = a_TexCoord; gl_Position = g_ModelViewProjectionMatrix * vec4(a_Position, 1.0); }
'''
        entries['shaders/workshop/textprobe.frag'] = b'''
uniform sampler2D g_Texture1;
varying vec2 v_TexCoord;
void main() {
    vec4 sampleColor = texSample2D(g_Texture1, v_TexCoord);
    float valid = step(0.19, sampleColor.r) * step(sampleColor.r, 0.22);
    gl_FragColor = vec4(1.0 - valid, valid, 0.0, step(0.99, sampleColor.a));
}
'''
        objects.append({'id': 'probe', 'image': 'models/probe.json', 'origin': '160 90 0', 'size': '300 100',
                        'effects': [{'file': 'effects/textprobe/effect.json'}]})
    doc('scene.json', {'general': {'orthogonalprojection': {'width': 320, 'height': 180},
        'clearcolor': '0 0 0'}, 'objects': objects})
    header = struct.pack('<i', 8) + b'PKGV0024' + struct.pack('<i', len(entries))
    offset = 0
    for path, data in entries.items():
        encoded = path.encode()
        header += struct.pack('<i', len(encoded)) + encoded + struct.pack('<ii', offset, len(data))
        offset += len(data)
    target = root / name
    target.mkdir()
    (target / 'scene.pkg').write_bytes(header + b''.join(entries.values()))
    (target / 'project.json').write_text(json.dumps({'type': 'scene', 'title': name,
        'file': 'scene.json', 'workshopid': name}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', required=True, type=Path)
    root = parser.parse_args().out
    if not root.is_absolute() or (root.exists() and any(root.iterdir())):
        parser.error('--out must be an absolute empty directory')
    root.mkdir(parents=True, exist_ok=True)
    for name in ['direct-text', 'raw-text-sampler']:
        fixture(root, name)
    print(root)
