// Build and run the same renderer regression in WKWebView and WebView2.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';
import { verifyDesktop, verifyRendererCycles, verifyReleasedRepository } from './native-host-evidence.mjs';
import { hostFixtureBuild } from './host-fixture-build.mjs';
import { checkHostSequence } from './host-layer-evidence.mjs';

const exec = promisify(execFile);
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const root = fileURLToPath(new URL('../../', import.meta.url));
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const requestedOutput = option('--output');
const buildOnly = process.argv.includes('--build-only');
const runOnly = process.argv.includes('--run-only');
const isWindows = process.platform === 'win32';
const cycles = process.argv.includes('--cycles') ? Number(option('--cycles')) : 1;
const control = process.argv.includes('--control');
const idleMs = process.argv.includes('--idle') ? 600000 : 0;
assert.ok(!idleMs || isWindows && cycles === 60 && !runOnly,
  'Use --idle when building a 60-cycle Windows candidate.');
const authorArchive = option('--author-archive');
const hostLayers = process.argv.includes('--host-layers');
assert.ok(!hostLayers || !runOnly && !authorArchive && !control && cycles === 1,
  'Use --host-layers with a separate single-cycle build.');
assert.ok((isWindows || process.platform === 'darwin') && path.isAbsolute(requestedOutput ?? '') && !(buildOnly && runOnly),
  'Use macOS or Windows and an absolute --output. Use --run-only to start an existing candidate.');
assert.ok(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 240 && (!runOnly || !process.argv.includes('--cycles')),
  'Use --cycles 1–240 when building a candidate.');
assert.ok(!control || !runOnly && cycles > 1, 'Use --control with a multi-cycle build.');
assert.ok(!process.argv.includes('--author-archive') || authorArchive && !runOnly && !control && cycles === 1,
  'Use --author-archive with one cycle and a path to the modified LRCLIB archive.');
if (!runOnly) await mkdir(requestedOutput);
const output = await realpath(requestedOutput);
const env = { ...process.env };
delete env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS;

const metadata = runOnly ? JSON.parse(await readFile(path.join(output, 'build.json'), 'utf8')) : await prepare();
if (buildOnly) console.log(JSON.stringify(metadata));
else await run(metadata);

async function prepare() {
  const sdkName = isWindows ? 'plugin_sdk.exe' : 'plugin_sdk';
  const sdk = path.resolve(root, option('--sdk') ?? path.join('src-tauri/target/debug', sdkName));
  delete process.env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS;
  const suffix = Date.now();
  const identifier = `com.nanomusic.pluginrenderer.r${suffix}`;
  const productName = `NanoMusic ${authorArchive ? 'Author' : 'Renderer'} QA ${suffix}`;
  const frontend = path.join(output, 'frontend');
  const theme = path.join(output, 'theme');
  const music = path.join(output, 'music');
  const archive = path.join(output, authorArchive ? 'author.nmplugin' : 'harbor.nmplugin');
  let author;
  if (authorArchive) {
    await copyFile(path.resolve(authorArchive), archive);
    const { stdout } = await exec(sdk, ['plugin-check', archive, '--ready'], { cwd: root });
    const { plugin, digest } = JSON.parse(stdout);
    const source = plugin.contributions.find(item => item.type === 'source.lyrics');
    assert.ok(source && plugin.id !== 'com.example.nanomusic.lrclib', 'Use a modified SDK source with its own ID');
    author = { id: plugin.id, sourceId: source.id, digest, sha256: sha256(await readFile(archive)) };
  } else {
    await cp(path.join(root, 'examples/plugins/harbor'), theme, { recursive: true });
    const manifestFile = path.join(theme, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    manifest.contributions[0].background = 'icon.png';
    await writeFile(manifestFile, JSON.stringify(manifest, null, 2));
    await exec(sdk, ['plugin-pack', theme, archive], { cwd: root });
  }
  await mkdir(music);
  const wav = path.join(music, 'Renderer Continuity.wav');
  const rate = 16000;
  const bytes = rate * 2 * (75 + (cycles - 1) * 5);
  const fixture = Buffer.alloc(44 + bytes);
  fixture.write('RIFF', 0);
  fixture.writeUInt32LE(36 + bytes, 4);
  fixture.write('WAVEfmt ', 8);
  fixture.writeUInt32LE(16, 16);
  fixture.writeUInt16LE(1, 20);
  fixture.writeUInt16LE(1, 22);
  fixture.writeUInt32LE(rate, 24);
  fixture.writeUInt32LE(rate * 2, 28);
  fixture.writeUInt16LE(2, 32);
  fixture.writeUInt16LE(16, 34);
  fixture.write('data', 36);
  fixture.writeUInt32LE(bytes, 40);
  for (let i = 0; i < bytes / 2; i++)
    fixture.writeInt16LE(Math.round(3500 * Math.sin(i * 2 * Math.PI * 220 / rate)), 44 + i * 2);
  await writeFile(wav, fixture);

  const lyrics = "[00:00.00]Renderer continuity\n[00:40.00]Host lyrics\n[01:00.00]End\n";
  if (hostLayers) await writeFile(path.join(music, 'Renderer Continuity.lrc'), lyrics);
  let pickerInjected = false;
  await build({
    root,
    define: { __RENDERER_HOST_LAYERS__: JSON.stringify(hostLayers) },
    plugins: [hostLayers && hostFixtureBuild(), {
      name: 'native-plugin-renderer-probe',
      enforce: 'pre',
      resolveId(source, importer) {
        if (author && source === '@tauri-apps/plugin-dialog' && importer?.endsWith('/ThemeManagerPanel.tsx')) {
          return '\0nano-author-package-picker';
        }
      },
      load(id) {
        if (id === '\0nano-author-package-picker') {
          pickerInjected = true;
          return `export const open = async () => ${JSON.stringify(archive)};`;
        }
      },
      transformIndexHtml: {
        order: 'pre',
        handler: html => html.replace('<script type="module" src="/src/main.tsx">', [
          `<script type="module" src="/scripts/extensions/plugin-native-${author ? 'author' : 'renderer'}-probe.ts"></script>`,
          '<script type="module" src="/src/main.tsx">',
        ].join('\n')),
      },
    }],
    build: { outDir: frontend, emptyOutDir: true },
  });
  if (author) assert.ok(pickerInjected, 'Author fixture package picker was not injected');
  await writeFile(path.join(frontend, 'renderer-fixtures.json'), JSON.stringify({ identifier, music, package: archive, isWindows, cycles, control, idleMs, author, hostLayers }));
  const configPath = path.join(output, 'tauri.qa.conf.json');
  const sourceConfig = isWindows ? 'tauri.conf.json' : 'tauri.macos.conf.json';
  const tauriRoot = path.join(root, 'src-tauri');
  const product = JSON.parse(await readFile(path.join(tauriRoot, sourceConfig), 'utf8'));
  // A Windows drive-letter path is also a URL to Tauri's FrontendDist parser.
  const frontendDist = path.relative(tauriRoot, frontend);
  assert.ok(!path.isAbsolute(frontendDist), 'Use an output directory on the same drive as the checkout.');
  await writeFile(configPath, JSON.stringify({
    identifier, productName,
    build: { beforeBuildCommand: '', frontendDist: frontendDist.split(path.sep).join('/') },
    app: {
      windows: [{ ...product.app.windows[0], title: productName, devtools: false }],
      // The Windows product folder picker grants assets before invoking the scanner.
      // This unattended candidate pre-authorizes only its generated fixture.
      ...(isWindows ? { security: { assetProtocol: {
        enable: true, scope: [...product.app.security.assetProtocol.scope, wav],
      } } } : {}),
    },
    bundle: isWindows ? { active: false } : { active: true, targets: ['app'], fileAssociations: [] },
  }));
  const buildLog = path.join(output, 'build.log');
  try {
    const result = await exec(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--config', configPath,
      ...(isWindows ? ['--no-bundle'] : []),
      '--', '--locked', '--no-default-features', '--features', 'plugin-release-candidate'],
    { cwd: root, env, maxBuffer: 8 * 1024 * 1024, timeout: 600000 });
    await writeFile(buildLog, result.stdout + result.stderr);
  } catch (error) {
    await writeFile(buildLog, String(error.stdout ?? '') + String(error.stderr ?? ''));
    throw Error(`Native build failed. See ${buildLog}`, { cause: error });
  }

  const app = isWindows ? path.join(output, 'nanomusic-renderer-qa.exe')
    : path.join(root, 'src-tauri/target/release/bundle/macos', productName + '.app');
  if (isWindows) await copyFile(path.resolve(root, env.CARGO_TARGET_DIR ?? 'src-tauri/target', 'release/nanomusic.exe'), app);
  else await exec('codesign', ['--verify', '--deep', '--strict', app]);
  const binary = isWindows ? app : path.join(app, 'Contents/MacOS/nanomusic');
  const binarySha256 = sha256(await readFile(binary));
  const metadata = { identifier, app, binarySha256, musicSha256: sha256(fixture), lyricsSha256: hostLayers ? sha256(lyrics) : undefined, cycles, control, idleMs, author };
  await writeFile(path.join(output, 'build.json'), JSON.stringify(metadata, null, 2));
  return metadata;
}

async function run(metadata) {
  const { identifier, app, binarySha256, musicSha256, lyricsSha256, cycles = 1, control = false, idleMs = 0, author } = metadata;
  assert.ok(idleMs === 0 || isWindows && cycles === 60 && idleMs === 600000);
  assert.match(identifier, /^com\.nanomusic\.pluginrenderer\.r[0-9]+$/);
  assert.ok(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 240);
  const binary = isWindows ? app : path.join(app, 'Contents/MacOS/nanomusic');
  if (!isWindows) await exec('codesign', ['--verify', '--deep', '--strict', app]);
  assert.equal(sha256(await readFile(binary)), binarySha256);
  const musicPath = path.join(output, 'music/Renderer Continuity.wav');
  assert.equal(sha256(await readFile(musicPath)), musicSha256, 'Generated WAV changed since the build');
  const checkLyrics = async () => {
    if (lyricsSha256) assert.equal(sha256(await readFile(path.join(output, 'music/Renderer Continuity.lrc'))), lyricsSha256);
  };
  await checkLyrics();
  if (author) assert.equal(sha256(await readFile(path.join(output, 'author.nmplugin'))), author.sha256);
  const checkpointPath = path.join(output, 'plugin-renderer/checkpoint.json');
  const resultPath = path.join(output, 'plugin-renderer/result.json');
  await assert.rejects(readFile(resultPath), { code: 'ENOENT' }, 'Use a fresh candidate for a complete run.');
  const consoleAtStart = await consoleState();
  const receipt = { identifier, binarySha256, lyricsSha256, cycles, control, idleMs, author, consoleAtStart, status: 'failed' };
  const macAuthor = Boolean(author && !isWindows);
  const nativeLog = path.join(output, 'native.log');
  const launchEnv = { ...env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output };
  const timeoutMs = author || lyricsSha256 ? 90000 : 35000 + (cycles - 1) * 5000 + idleMs;
  const memoryPath = path.join(output, 'memory.json');
  let child;
  let closed;
  let memoryMonitor;
  let runLog = '';
  let launchError;
  let result;
  try {
    if (consoleAtStart === 'locked' && !macAuthor) {
      receipt.status = 'desktop-locked';
      throw Error('The macOS console is locked. Unlock the desktop and retry with --run-only.');
    }
    await rm(checkpointPath, { force: true });
    const profile = isWindows ? await mkdtemp(path.join(output, '.webview-profile-')) : undefined;
    if (macAuthor) {
      assert.equal((await authorProcesses(binary)).length, 0, 'Isolated author app is already running');
      await writeFile(nativeLog, '');
      receipt.launcher = 'Launch Services';
      child = spawn('/usr/bin/open', ['-n', '-W', '-a', app,
        '--env', `NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT=${output}`,
        '--stdout', nativeLog, '--stderr', nativeLog], { cwd: output, env: launchEnv });
    } else {
      child = spawn(binary, [], {
        cwd: output, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...launchEnv, ...(profile ? { WEBVIEW2_USER_DATA_FOLDER: profile } : {}) },
      });
    }
    child.on('error', error => { launchError = error; });
    closed = new Promise(resolve => child.once('close', resolve));
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { runLog += data; });
    if (cycles > 1 && child.pid) {
      const monitor = profile
        ? ['webview2-process-monitor.mjs', String(child.pid), binary, profile, memoryPath, String(timeoutMs)]
        : ['theme-process-monitor.mjs', '--host-pid', String(child.pid), '--output', memoryPath, '--duration-ms', String(timeoutMs)];
      memoryMonitor = spawn(process.execPath, [path.join(root, 'scripts/extensions', monitor[0]), ...monitor.slice(1)],
        { stdio: 'ignore' });
      memoryMonitor.on('error', error => { receipt.memoryError = error.message; });
    }
    for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
      if (launchError) throw launchError;
      try { result = JSON.parse(await readFile(resultPath, 'utf8')); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw Error(`Isolated native app exited before a result (code ${child.exitCode}, signal ${child.signalCode})`);
      }
      await delay(100);
    }
    if (result === undefined) {
      receipt.status = 'timed-out';
      throw Error(`Native result timed out. See ${output}`);
    }
    assert.ok(result?.passed, JSON.stringify(result));
    if (author) {
      assert.deepEqual(result.stages, ['reviewed', 'installed', 'enabled', 'searched', 'previewed', 'applied', 'disabled', 'removed']);
      assert.equal(result.digest, author.digest);
      assert.ok(result.candidateCount >= 1 && result.candidateCount <= 5);
    } else {
      const stages = control ? ['baseline'] : ['baseline', 'installed', 'enabled', 'selected', 'disabled', 'removed'];
      assert.deepEqual(result.timeline.map(row => row.stage), stages);
    }
    assert.equal(Boolean(result.hostLayers), Boolean(lyricsSha256));
    if (lyricsSha256 || cycles > 1) {
      receipt.engine = verifyDesktop(result.desktop, identifier, process.platform);
    }
    if (lyricsSha256) {
      checkHostSequence(result.hostLayers);
      await checkLyrics();
    }
    if (cycles > 1) verifyRendererCycles(result, cycles, control);
    if (idleMs) {
      assert.equal(result.idle.length, 11);
      assert.ok(result.idle.at(-1).elapsedMs >= idleMs);
    }
    assert.equal(sha256(await readFile(musicPath)), musicSha256);
    receipt.status = 'passed';
  } catch (error) {
    receipt.error = error.message;
    throw error;
  } finally {
    if (child) {
      receipt.consoleAtEnd = await consoleState();
      receipt.checkpoint = await readFile(checkpointPath, 'utf8')
        .then(contents => JSON.parse(contents)).catch(() => undefined);
      receipt.exitCode = child.exitCode;
      receipt.signalCode = child.signalCode;
      if (macAuthor) {
        for (const pid of await authorProcesses(binary)) stopAuthor(pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
      await Promise.race([closed, delay(2000, undefined, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (macAuthor) {
        for (const pid of await authorProcesses(binary)) stopAuthor(pid, 'SIGKILL');
        runLog += await readFile(nativeLog, 'utf8');
      }
      await writeFile(path.join(output, 'run.log'), runLog);
    }
    if (memoryMonitor) {
      if (memoryMonitor.exitCode === null && memoryMonitor.signalCode === null) {
        await Promise.race([
          new Promise(resolve => memoryMonitor.once('close', resolve)),
          delay(isWindows ? 12000 : 4000),
        ]);
        if (memoryMonitor.exitCode === null && memoryMonitor.signalCode === null) memoryMonitor.kill();
      }
      receipt.memoryPath = memoryPath;
      receipt.memoryExitCode = memoryMonitor.exitCode;
    }
    if (isWindows && cycles > 1 && receipt.status === 'passed' && receipt.memoryExitCode !== 0) {
      receipt.status = 'monitor-failed';
      receipt.error = 'WebView2 process observations did not complete';
    }
    if (isWindows && cycles > 1 && receipt.status === 'passed') {
      try {
        // The renderer verified in-memory release on each unload. Independently
        // check the persisted repository after this exact process has exited.
        assert.ok(child.exitCode !== null || child.signalCode, 'Candidate is still running');
        const { DatabaseSync } = await import('node:sqlite');
        const file = path.join(process.env.APPDATA, identifier, 'extensions/state.sqlite');
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
          const state = JSON.parse(db.prepare('SELECT body FROM state WHERE id=1').get().body);
          receipt.repository = { revision: state.revision, packages: state.packages.length,
            skin: state.desired?.skin ?? null,
            ...db.prepare('SELECT (SELECT count(*) FROM versions) AS versions, (SELECT count(*) FROM files) AS files, (SELECT count(*) FROM saved_settings) AS settings, (SELECT count(*) FROM identities) AS identities').get() };
          verifyReleasedRepository(receipt.repository, control);
        } finally {
          db.close();
        }
      } catch (error) {
        receipt.status = 'release-failed';
        receipt.error = error.message;
      }
    }
    await writeFile(path.join(output, 'launcher.json'), JSON.stringify(receipt, null, 2));
  }
  if (receipt.status !== 'passed') throw Error(receipt.error);
  console.log(JSON.stringify({ identifier, binarySha256, resultPath,
    ...(author ? { stages: result.stages } : { timeline: result.timeline }) }));
}

async function authorProcesses(binary) {
  const { stdout } = await exec('/bin/ps', ['-axo', 'pid=,comm=']);
  return stdout.split('\n').flatMap(line => {
    const row = line.match(/^\s*(\d+)\s+(.+)$/);
    return row?.[2] === binary ? [Number(row[1])] : [];
  });
}

function stopAuthor(pid, signal) {
  try { process.kill(pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}

async function consoleState() {
  if (isWindows) return 'unchecked';
  try {
    const { stdout } = await exec('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-l'], { timeout: 2000 });
    const sessions = stdout.split('\n').find(line => line.includes('"IOConsoleUsers"'));
    const active = sessions?.match(/\{[^{}]*\}/g)?.find(session =>
      session.includes('"kCGSSessionOnConsoleKey"=Yes'));
    if (!active) return 'unknown';
    return active.includes('"CGSSessionScreenIsLocked"=Yes') ? 'locked' : 'unlocked';
  } catch {
    return 'unknown';
  }
}
