"""Read-only scoped inventory; writes only this new evidence directory."""
import hashlib
import json
import os
import pathlib
import subprocess
import time

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
assert not (HERE / 'hash-verification-before.json').exists(), 'Use a NEW evidence directory; never overwrite this completed inventory'


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(4 * 1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def save(name, data):
    (HERE / name).write_text(json.dumps(data, indent=2) + '\n')


def size(path):
    rows = []
    for current, dirs, files in os.walk(path, followlinks=False):
        for name in files:
            p = pathlib.Path(current) / name
            s = p.lstat()
            rows.append((s.st_dev, s.st_ino, s.st_size, s.st_blocks * 512))
    unique = {r[:2]: r for r in rows}
    return {'path': str(path), 'files': len(rows),
            'logicalBytes': sum(r[2] for r in rows),
            'allocatedFileBytesUniqueInodes': sum(r[3] for r in unique.values()),
            'duKiB': int(subprocess.check_output(['du', '-sk', str(path)], text=True).split()[0])}


def verify(root, rows):
    for r in rows:
        p = root / r['path']
        assert p.is_file() and not p.is_symlink(), p
        assert p.stat().st_size == r['bytes'] and sha(p) == r['sha256'], p
    return {'root': str(root), 'filesVerified': len(rows),
            'bytesVerified': sum(r['bytes'] for r in rows), 'allHashesMatch': True}


base = REPO / 'docs/plugin-p04-evidence'
historical = []
old = json.loads((base / 'short-ownership-wave-2026-10-17/preservation-verification.json').read_text())
for item in old['historicalEvidence']:
    root = pathlib.Path(item['root'])
    inv = root / item['inventoryFile']
    assert sha(inv) == item['inventorySha256'], inv
    historical.append(verify(root, json.loads(inv.read_text())['files']) |
                      {'inventory': str(inv), 'inventorySha256': sha(inv)})
for name in ['short-ownership-wave-2026-10-17', 'stack16-wave-2026-10-17']:
    root = base / name
    inv = root / 'inventory.json'
    historical.append(verify(root, json.loads(inv.read_text())['files']) |
                      {'inventory': str(inv), 'inventorySha256': sha(inv)})
raw = []
for name in ['ordinary-matrix-2026-10-17', 'handle-fixed-mixed30-2026-10-17',
             'short-ownership-wave-2026-10-17', 'stack16-wave-2026-10-17']:
    inv = base / name / 'local-raw-inventory.json'
    d = json.loads(inv.read_text())
    root = pathlib.Path(d['localRoot'])
    raw.append(verify(root, d['files']) | {'inventory': str(inv), 'inventorySha256': sha(inv),
                                        'disposition': 'retain in place; not Git/off-device backup'})
save('hash-verification-before.json', {'at': time.time(), 'historical': historical, 'rawCaches': raw})

# Hash every retained app, including failed/aborted and older bundles. Do not
# assume a timestamped QA build is byte-identically reconstructible from Git.
apps = []
for root in sorted((REPO / 'src-tauri/target/release/bundle/macos').glob('*.app')):
    rows = [{'path': str(p.relative_to(root)), 'bytes': p.stat().st_size, 'sha256': sha(p)}
            for p in sorted(root.rglob('*')) if p.is_file() and not p.is_symlink()]
    apps.append({'root': str(root), 'files': rows, 'size': size(root), 'disposition': 'retain in place'})
save('retained-apps.json', apps)

locks = ['bun.lock', 'package.json', 'src-tauri/Cargo.lock', 'src-tauri/Cargo.toml',
         'src-tauri/tauri.conf.json', 'vite.config.ts']
save('candidate-and-dependencies.json', {
    'head': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip(),
    'productSource': '04721827c8bcba4312af8fe685666bc3307ba1a5',
    'handleFix': '94096bc', 'qaRenderer': '98d2b297e2b0202f230bd9351340feda1bd51f9a',
    'latestBinarySha256': 'd5b27c9c0ba107e551384305d5cefe710e8d225106f64c183c4b1eb06621bf6e',
    'frozenBindings': str(base / 'stack16-wave-2026-10-17/run/stack-candidate-binding.json'),
    'files': [{'path': p, 'bytes': (REPO/p).stat().st_size, 'sha256': sha(REPO/p)} for p in locks],
    'thresholdsOrProductChanged': False})

paths = [p for p in REPO.iterdir() if p.is_dir() and p.name != '.git']
paths += [REPO / 'src-tauri/target']
paths += list((REPO / 'src-tauri/target').iterdir())
temps = [p for p in pathlib.Path('/private/tmp').glob('*nanomusic*') if p.is_dir()]
temps += list(pathlib.Path('/var/folders/t3/7zymsf314pn6_7vmxzcdsvl00000gn/T').glob('nanomusic-*'))
save('directory-inventory.json', {'at': time.time(), 'project': [size(p) for p in paths if p.is_dir()],
      'temporary': [size(p) for p in temps if p.is_dir()],
      'note': 'Rows overlap; do not add parent and child. st_blocks/du are not exclusive physical APFS extents.'})

cleanup = []
target = REPO / 'src-tauri/target'
for profile in ['debug', 'release', 'aarch64-apple-darwin/release',
                'x86_64-apple-darwin/release', 'universal-apple-darwin/release']:
    for name in ['deps', 'build', 'incremental', '.fingerprint']:
        p = target / profile / name
        if p.is_dir():
            s = p.lstat()
            cleanup.append(size(p) | {'device': s.st_dev, 'inode': s.st_ino,
                                    'purpose': 'rebuildable compiler cache; not application bundle or raw evidence'})
save('cleanup-plan.json', {'scope': 'Only explicit generated compiler-cache directories; keep all root executables and complete app bundles',
    'paths': cleanup, 'estimatedDuKiB': sum(r['duKiB'] for r in cleanup),
    'notDeleted': ['All *.local evidence and original /tmp raw records', 'All release/bundle applications',
                   'All root debug/release/architecture executables', 'node_modules, dist, fixtures, external materials',
                   'Git objects, refs, locks and historical successful/failed/aborted evidence'],
    'executeRequires': 'Recheck exact directory identities, target-open files and active processes; no product mutation'})
print(json.dumps({'historicalFilesVerified': sum(x['filesVerified'] for x in historical),
    'rawCacheFilesVerified': sum(x['filesVerified'] for x in raw),
    'rawCacheBytesVerified': sum(x['bytesVerified'] for x in raw), 'retainedApps': len(apps),
    'compilerCacheDuGiB': sum(r['duKiB'] for r in cleanup) / 1048576}, indent=2))
