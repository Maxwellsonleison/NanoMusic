"""Restore frozen QA fixtures as independent files; never extract tar links."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile


def restore(archive_path, inventory_path, output):
    inventory = json.loads(inventory_path.read_text())
    if not output.is_absolute() or output.exists():
        raise ValueError("a new absolute output directory is required")
    expected = {row["path"]: row for row in inventory["files"]}
    with tarfile.open(archive_path) as archive:
        members = archive.getmembers()
        by_name = {}
        for member in members:
            parts = PurePosixPath(member.name)
            if (parts.is_absolute() or ".." in parts.parts or
                    member.name in by_name or not (member.isdir() or member.isfile() or member.islnk())):
                raise ValueError("unsafe/duplicate fixture archive member")
            by_name[member.name] = member
        for member in members:
            if member.islnk() and (member.linkname not in by_name or
                    not by_name[member.linkname].isfile()):
                raise ValueError("fixture links must name a regular member")
        files = {m.name for m in members if not m.isdir()}
        if files != set(expected) | {"inventory.json"}:
            raise ValueError("archive paths do not match the frozen inventory")
        output.mkdir()
        for name in sorted(files):
            member = by_name[name]
            target = output / name
            target.parent.mkdir(parents=True, exist_ok=True)
            # extractfile resolves content in the archive; a new file is always
            # written, so product anti-hardlink checks keep their original meaning.
            stream = archive.extractfile(member)
            if stream is None:
                raise ValueError("missing fixture content")
            digest = hashlib.sha256()
            size = 0
            with target.open("xb") as destination:
                while True:
                    chunk = stream.read(1024 * 1024)
                    if not chunk:
                        break
                    destination.write(chunk)
                    digest.update(chunk)
                    size += len(chunk)
            if name in expected:
                row = expected[name]
                if size != row["bytes"] or digest.hexdigest() != row["sha256"]:
                    raise ValueError("fixture content mismatch: " + name)
            elif json.loads(target.read_text()) != inventory:
                raise ValueError("embedded inventory mismatch")
            if target.stat().st_nlink != 1:
                raise ValueError("restored fixture is not independent: " + name)
    return {"verifiedFiles": len(expected), "allBytesMatch": True,
            "allFilesIndependent": True, "output": str(output),
            "archiveSha256": hashlib.sha256(archive_path.read_bytes()).hexdigest()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(restore(args.archive, args.inventory, args.output), indent=2))
