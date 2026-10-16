"""Generate the examples' original gradient PNGs using only the Python standard library."""
from pathlib import Path
import struct
import zlib
root = Path(__file__).resolve().parents[2]
def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
width, height = 320, 180
pixels = b''.join(b'\0' + bytes(value for x in range(width) for value in (20+x//5,24+y//5,65+(x+y)//8)) for y in range(height))
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB',width,height,8,2,0,0,0)) + chunk(b'IDAT',zlib.compress(pixels,9)) + chunk(b'IEND',b'')
for name in ('video-spectrum','integrated-lyrics'):
    (root/'examples/themes'/name/'assets/poster.png').write_bytes(png)
