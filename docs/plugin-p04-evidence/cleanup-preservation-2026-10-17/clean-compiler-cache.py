"""Execute only the reviewed generated-cache allowlist; never raw evidence."""
import json
import pathlib
import re
import shutil
import subprocess
import time

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
plan = json.loads((HERE / 'cleanup-plan.json').read_text())
assert not (HERE / 'cleanup-result.json').exists(), 'Do not overwrite a cleanup attempt'
allowed = {
    REPO / 'src-tauri/target' / profile / name
    for profile in ['debug', 'release', 'aarch64-apple-darwin/release',
                    'x86_64-apple-darwin/release', 'universal-apple-darwin/release']
    for name in ['deps', 'build', 'incremental', '.fingerprint']
}
paths = []
for row in plan['paths']:
    p = pathlib.Path(row['path'])
    assert p in allowed and p.resolve() == p and not p.is_symlink(), p
    s = p.lstat()
    assert (s.st_dev, s.st_ino) == (row['device'], row['inode']), p
    paths.append(p)

# No active build/test, and no open target files visible to this user's lsof.
processes = subprocess.check_output(['ps', '-axo', 'pid,ppid,comm,args'], text=True, errors='replace')
active = []
for line in processes.splitlines()[1:]:
    parts = line.split(None, 3)
    if len(parts) < 4:
        continue
    executable = pathlib.Path(parts[2]).name
    if executable in {'cargo', 'rustc', 'xctrace', 'instruments', 'nanomusic'}:
        active.append(line)
    elif executable in {'node', 'bun', 'python3', 'python'} and str(REPO) in parts[3] and re.search(r'vite|vitest|pytest|theme-native|theme-packaged|stack16-observe', parts[3]):
        active.append(line)
assert not active, active
opened = subprocess.run(['lsof', '-nP', '+D', str(REPO/'src-tauri/target')], capture_output=True, text=True)
assert opened.returncode == 1 and not opened.stdout.strip() and not opened.stderr.strip(), opened
for file in ['stack16-replay.json', 'short-wave-replay.json', 'ordinary-replay.json']:
    assert json.loads((HERE/file).read_text())['exitCode'] == 0, file

result = {'startedAt': time.time(), 'plan': 'cleanup-plan.json',
          'openFileCheck': {'exitCode': opened.returncode, 'stdout': opened.stdout, 'stderr': opened.stderr},
          'activeBuildTestProcesses': active, 'deleted': [],
          'scope': 'Generated compiler caches only; all bundles/root binaries/raw originals retained',
          'beforeTargetDu': subprocess.check_output(['du', '-sk', str(REPO/'src-tauri/target')], text=True),
          'beforeDf': subprocess.check_output(['df', '-k', str(REPO)], text=True)}
(HERE/'cleanup-result.json').write_text(json.dumps(result, indent=2)+'\n')
for p in paths:
    shutil.rmtree(p)
    result['deleted'].append(str(p))
    (HERE/'cleanup-result.json').write_text(json.dumps(result, indent=2)+'\n')
result['finishedAt'] = time.time()
result['afterTargetDu'] = subprocess.check_output(['du', '-sk', str(REPO/'src-tauri/target')], text=True)
result['afterDf'] = subprocess.check_output(['df', '-k', str(REPO)], text=True)
result['targetDuReductionBytes'] = (int(result['beforeTargetDu'].split()[0])-int(result['afterTargetDu'].split()[0]))*1024
result['note'] = 'du/stat allocation is not exclusive APFS extents; df is system-wide and includes concurrent unrelated writes. Rebuild costs increase; product/source/candidate unchanged.'
(HERE/'cleanup-result.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result, indent=2))
