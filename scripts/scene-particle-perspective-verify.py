"""Verify original depth probes from scene:graph:capture PNGs.

Requires Pillow. Pixel positions and size ratios are derived independently
from a 90 degree, distance 1000 camera at a 2000x2000 design, cover-presented
at 1280x720. Checks both rendering backends; this does not certify Native
camera parameters or original particle simulation parity.
"""
import argparse
import json
from pathlib import Path
from PIL import Image

parser = argparse.ArgumentParser()
parser.add_argument('--root', required=True, type=Path)
root = parser.parse_args().root
checks = []
for name in ['perspective-depth', 'flat-depth']:
    for backend in ['graph', 'legacy']:
        for time in [1, 5, 10]:
            image = Image.open(root/name/f'batch1_t{time}_{backend}.png').convert('RGB')
            assert image.size == (1280, 720)
            boxes = [None, None, None]; magenta = 0
            for index, pixel in enumerate(image.getdata()):
                x, y = index % 1280, index // 1280
                for channel in range(3):
                    if pixel[channel] > 180 and all(pixel[other] < 80 for other in range(3) if other != channel):
                        box = boxes[channel]
                        boxes[channel] = [x, y, x, y] if box is None else [min(box[0], x), min(box[1], y), max(box[2], x), max(box[3], y)]
                magenta += int(pixel[0] > 180 and pixel[2] > 180 and pixel[1] < 80)
            perspective = name == 'perspective-depth'
            expected = [(256, 51), (640, 26), (736, 13)] if perspective else [(448, 26), (640, 26), (832, 26)]
            for colour, box, (centre, width) in zip(['red', 'green', 'blue'], boxes, expected):
                passed = bool(box and abs((box[0]+box[2])/2-centre) <= 2
                    and abs(box[2]-box[0]+1-width) <= 3 and abs((box[1]+box[3])/2-360) <= 2)
                checks.append({'name': f'{name}/{backend}/{colour}@{time}', 'box': box,
                    'expectedCentreX': centre, 'expectedWidth': width, 'pass': passed})
            checks.append({'name': f'{name}/{backend}/behind@{time}', 'magentaPixels': magenta,
                'pass': magenta == 0 if perspective else magenta > 0})
(root/'perspective-checks.json').write_text(json.dumps(checks, indent=2)+'\n')
print(f'{sum(check["pass"] for check in checks)}/{len(checks)} GPU projection checks pass')
raise SystemExit(0 if all(check['pass'] for check in checks) else 1)
