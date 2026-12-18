"""Owned, deterministic image-boundary fixtures; never modify a product library."""
import hashlib
import json
import pathlib
import struct
import sys
import zlib


def save_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def chunk(tag, data):
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff))


def image_png(side, index, encoded_load=False):
    # Repeat eight-pixel runs, computing only one row per y group. Same fully
    # opaque pixels must still be decoded; PNG encoding cost is not the budget.
    compressor = zlib.compressobj(6)
    compressed = []
    if encoded_load:
        noise = bytearray(hashlib.shake_256(f"NanoMusic-P4/{index}".encode()).digest(side * side))
        noise[3::4] = b"\0" * (side * side // 4)
        rgba = bytearray(side * side * 4)
        rgba[0::4] = noise
        rgba[3::4] = b"\xff" * (side * side)
        for y in range(side):
            compressed.append(compressor.compress(b"\0" + rgba[y * side * 4:(y + 1) * side * 4]))
        compressed.append(compressor.flush())
        return (b"\x89PNG\r\n\x1a\n"
                + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", b"".join(compressed)) + chunk(b"IEND", b""))
    for y in range(0, side, 8):
        row = b"\0" + b"".join(bytes(((x // 8 + index * 29) % 256,
                                       (y // 8 + index * 41) % 256,
                                       ((x + y) // 16 + index * 53) % 256,
                                       255)) * 8 for x in range(0, side, 8))
        for _ in range(min(8, side - y)):
            compressed.append(compressor.compress(row))
    compressed.append(compressor.flush())
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", b"".join(compressed)) + chunk(b"IEND", b""))


def main():
    if (len(sys.argv) not in (2, 3) or not pathlib.Path(sys.argv[1]).is_absolute()
            or (len(sys.argv) == 3 and sys.argv[2] != "--encoded-load")):
        raise SystemExit("absolute NEW_OUTPUT_DIRECTORY [--encoded-load] required")
    output = pathlib.Path(sys.argv[1])
    output.mkdir()
    repository = pathlib.Path(__file__).resolve().parents[2]
    template = json.loads((repository / "examples/themes/integrated-lyrics/manifest.json").read_text(encoding="utf-8"))
    limits = json.loads((repository / "src/extensions/contracts/limits.json").read_text(encoding="utf-8"))
    limits.update(json.loads((repository / "scripts/extensions/playback-limits.json").read_text(encoding="utf-8")))
    reports = []
    cases = [("unique64", 64, 1024, 64, 1),
             ("layers32", 128, 1024, 4, 32),
             ("side4096", 8, 4096, 4, 32)]
    if len(sys.argv) == 3:
        cases = [("encoded64", 64, 1024, 64, 1)]
    for case, count, side, visuals, layers in cases:
        package = output / case
        (package / "assets").mkdir(parents=True)
        manifest = json.loads(json.dumps(template))
        manifest.update({
            "id": f"dev.nanomusic.p4.{case}",
            "name": {"zh-CN": f"P4 {case}"},
            "description": {"zh-CN": "自有图片边界诊断，仅用于隔离 QA 应用"},
            "capabilities": {"required": ["assets.read-own"], "optional": []},
            "settings": {"version": 1, "fields": []},
            "contributions": {"visuals": []},
        })
        assets = []
        for index in range(count):
            name = f"assets/image-{index + 1:03d}.png"
            data = image_png(side, index, case == "encoded64")
            (package / name).write_bytes(data)
            assets.append({"file": name, "encodedBytes": len(data),
                           "width": side, "height": side,
                           "nominalRgbaBytes": side * side * 4,
                           "sha256": hashlib.sha256(data).hexdigest()})
        assert len({a["sha256"] for a in assets}) == count
        for index in range(visuals):
            if case in ("unique64", "encoded64"):
                selected = [index]
            elif case == "layers32":
                selected = list(range(index * 32, (index + 1) * 32))
            else:
                selected = [index * 2 + n % 2 for n in range(32)]
            identifier = f"view-{index + 1:03d}"
            document = {"formatVersion": 1, "layers": []}
            for n, asset in enumerate(selected):
                layer = {"id": f"image-{n + 1}", "type": "image",
                         "asset": assets[asset]["file"], "opacity": 1}
                if layers > 1:
                    layer["rect"] = [(n % 4) / 4, (n // 4) / 8, 1 / 4, 1 / 8]
                document["layers"].append(layer)
            save_json(package / (identifier + ".json"), document)
            manifest["contributions"]["visuals"].append({
                "id": identifier, "name": {"zh-CN": f"{case} {index + 1:03d}"},
                "file": identifier + ".json", "poster": assets[selected[0]]["file"],
                "lyricMode": "host", "fallback": "poster",
            })
        save_json(package / "manifest.json", manifest)
        (package / "LICENSE.txt").write_text(
            "CC0 1.0 Universal. Deterministic generated image fixture by NanoMusic contributors; dedicated to the public domain.\n",
            encoding="utf-8")
        unique_per_visual = 1 if case in ("unique64", "encoded64") else 32 if case == "layers32" else 2
        render_bytes = unique_per_visual * side * side * 4
        decoded_bytes = count * side * side * 4
        assert render_bytes <= limits["renderBytes"]
        assert decoded_bytes <= limits["inspectionDecodedBytes"]
        assert side <= limits["imageSide"] and layers <= limits["layers"]
        reports.append({"case": case, "packageId": manifest["id"],
                        "visuals": visuals, "layers": layers,
                        "uniqueAssetsPerVisual": unique_per_visual,
                        "estimatedRenderBytes": render_bytes,
                        "packageDecodedBytes": decoded_bytes,
                        "encodedBytes": sum(a["encodedBytes"] for a in assets),
                        "assets": assets})
        print(f"{case}: {count} assets; render={render_bytes}; package decode={decoded_bytes}", flush=True)
    save_json(output / "fixture-inventory.json", {
        "license": "CC0-1.0", "limits": limits, "cases": reports,
        "generation": ("PNG RGBA8; R=SHAKE256(UTF8('NanoMusic-P4/'+index)), every fourth R=0; G=B=0,A=255; zlib6" if len(sys.argv) == 3 else "PNG RGBA8; eight-pixel runs; evaluate at run/group origin (x,y multiples8): R=(x//8+i*29)%256 G=(y//8+i*41)%256 B=((x+y)//16+i*53)%256 A=255; zlib6"),
        "scope": "image counts, dimensions, layer, render and inspection decode boundaries; not worst CPU/video/encoded-file/ZIP load",
    })


if __name__ == "__main__":
    main()
