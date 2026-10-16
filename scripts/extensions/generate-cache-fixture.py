"""Generate owned P4 cache fixtures outside the product; never replace a folder."""
import hashlib
import json
import pathlib
import struct
import sys
import zlib

root = pathlib.Path(sys.argv[1]) if len(sys.argv) == 2 else None
if root is None or not root.is_absolute():
    raise SystemExit("absolute NEW_OUTPUT_DIRECTORY required")
root.mkdir()  # Refuse replacement of previous evidence or product directories.
package = root / "owned-cache-theme"
(package / "assets").mkdir(parents=True)
repository = pathlib.Path(__file__).resolve().parents[2]
manifest = json.loads((repository / "examples/themes/integrated-lyrics/manifest.json").read_text())
manifest.update({
    "id": "dev.nanomusic.p4.cache-images",
    "name": {"zh-CN": "P4 自有缓存图片"},
    "description": {"zh-CN": "仅用于隔离 QA 应用的固定图片负载诊断"},
    "capabilities": {"required": ["assets.read-own"], "optional": []},
    "settings": {"version": 1, "fields": []},
    "contributions": {"visuals": []},
})


def chunk(tag, data):
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff))


assets = []
for index in range(8):
    raw = bytearray()
    for y in range(2048):
        raw.append(0)
        for x in range(2048):
            raw.extend(((x // 8 + index * 29) % 256,
                        (y // 8 + index * 41) % 256,
                        ((x + y) // 16 + index * 53) % 256, 255))
    image = (b"\x89PNG\r\n\x1a\n"
             + chunk(b"IHDR", struct.pack(">IIBBBBB", 2048, 2048, 8, 6, 0, 0, 0))
             + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))
    name = f"assets/image-{index + 1:02d}.png"
    (package / name).write_bytes(image)
    visual = f"visual-{index + 1:02d}.json"
    (package / visual).write_text(json.dumps({"formatVersion": 1, "layers": [
        {"id": "image", "type": "image", "asset": name, "opacity": 1}
    ]}, indent=2) + "\n")
    manifest["contributions"]["visuals"].append({
        "id": f"image-{index + 1:02d}", "name": {"zh-CN": f"缓存图片 {index + 1:02d}"},
        "file": visual, "poster": name, "lyricMode": "host", "fallback": "poster",
    })
    assets.append({"file": name, "encodedBytes": len(image),
                   "nominalRgbaBytes": 2048 * 2048 * 4,
                   "sha256": hashlib.sha256(image).hexdigest()})
(package / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
(package / "LICENSE.txt").write_text("CC0 1.0 Universal. Deterministic generated image fixture by NanoMusic contributors; dedicated to the public domain.\n")
(root / "fixture-manifest.json").write_text(json.dumps({
    "packageId": manifest["id"], "license": "CC0-1.0", "assets": assets,
    "generation": "2048RGBA; R=(x//8+i*29)%256 G=(y//8+i*41)%256 B=((x+y)//16+i*53)%256 A=255; PNG zlib6",
    "encodedBytes": sum(item["encodedBytes"] for item in assets),
    "nominalDecodedBytes": sum(item["nominalRgbaBytes"] for item in assets),
}, indent=2) + "\n")
print(package)
