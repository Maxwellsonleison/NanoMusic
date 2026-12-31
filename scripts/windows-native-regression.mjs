// Drives the release application directly through Microsoft Edge Driver's WebView2 mode.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import http from 'node:http';
import { mkdir, writeFile, copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyPluginCandidate } from './extensions/plugin-windows-native.mjs';

if (process.platform !== 'win32') throw Error('This regression must run on Windows with msedgedriver installed.');
const pluginOnly = process.argv.includes('--plugins');
const playback = process.argv.includes('--playback');
const onlineSource = process.env.NANOMUSIC_VERIFY_SOURCE;
if (onlineSource) assert.ok(pluginOnly && !playback && ['lyrics', 'downloads', 'blocked', 'blocked-restart'].includes(onlineSource));
const recovery = process.env.NANOMUSIC_RECOVERY_STAGE;
if (playback || recovery) assert.ok(pluginOnly && process.env.NANOMUSIC_WINDOWS_QA_EXE,
  'Use an isolated Windows plugin candidate');
const root = path.resolve(import.meta.dirname, '..');
const evidence = (pluginOnly && process.env.NANOMUSIC_WINDOWS_QA_OUTPUT) || path.join(root, 'tests/.windows-regression', pluginOnly ? 'plugin-candidate' : '');
const library = path.join(evidence, '中文 音乐资料库', '歌曲 与歌词');
await mkdir(library, { recursive: true });
const report = { mode: recovery ? 'recovery' : playback ? 'playback' : onlineSource || (pluginOnly ? 'plugins' : 'desktop'), platform: process.platform, buildRef: pluginOnly ? process.env.GITHUB_SHA : process.env.BUILD_REF || process.env.GITHUB_SHA, checks: [], startedAt: new Date().toISOString() };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function nativeWindow(action = 'inspect', width = 1280, height = 820, directory = library, dialogTitle = 'Choose Music Folder') {
  const { stdout } = await promisify(execFile)('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/windows-native-window.ps1'),
    '-Action', action, '-Width', String(width), '-Height', String(height), '-Directory', directory,
    '-DialogTitle', dialogTitle, '-WindowTitle', pluginOnly ? 'NanoMusic Plugin QA' : 'NanoMusic',
    '-ExpectedPid', String(application?.pid ?? 0),
  ], { timeout: 30000 });
  return JSON.parse(stdout.trim());
}
function wav(seconds) {
  const rate = 16000, bytes = seconds * rate * 2, buffer = Buffer.alloc(44 + bytes);
  buffer.write('RIFF'); buffer.writeUInt32LE(36 + bytes, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(bytes, 40);
  for (let i = 0; i < bytes / 2; i++) buffer.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 220 / rate) * 1000), 44 + i * 2);
  return buffer;
}
if (!recovery && onlineSource !== 'blocked-restart') for (let i = 0; i < (pluginOnly ? 1 : 80); i++) {
  const name = `回归艺术家 ${i % 3} - ${String(i).padStart(3, '0')} 回归歌曲`;
  await writeFile(path.join(library, `${name}.wav`), wav(i === 0 ? 600 : 10));
  if (!pluginOnly || playback) await writeFile(path.join(library, `${name}.lrc`), '[00:00.00]Windows 歌词验证\n[00:02.00]中文路径与同步\n[00:04.00]播放继续\n');
}
if (!pluginOnly || playback) await copyFile(path.join(root, 'src/assets/rainwindow.mp4'), path.join(library, '999 视频回归.mp4'));

const driver = spawn(process.env.NANOMUSIC_EDGE_DRIVER || path.join(root, 'msedgedriver.exe'), ['--port=4444', '--verbose', `--log-path=${path.join(evidence, 'msedgedriver.log')}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let driverLog = '';
for (const stream of [driver.stdout, driver.stderr]) stream.on('data', chunk => { driverLog += chunk; });
driver.on('error', error => { driverLog += String(error); });
let application;
let applicationLog = '';
let session;
async function startApplication() {
  const binary = (pluginOnly && process.env.NANOMUSIC_WINDOWS_QA_EXE) || path.join(root, 'src-tauri/target/release/nanomusic.exe');
  if (pluginOnly) report.binarySha256 = createHash('sha256').update(await readFile(binary)).digest('hex');
  application = spawn(binary, [], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222', WEBVIEW2_USER_DATA_FOLDER: path.join(evidence, '.webview-profile') },
  });
  for (const stream of [application.stdout, application.stderr]) stream.on('data', chunk => { applicationLog += chunk; });
  application.on('error', error => { applicationLog += String(error); });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (application.exitCode !== null) throw Error(`Native application exited before WebView2 startup: ${application.exitCode}\n${applicationLog}`);
    try {
      const version = await new Promise((resolve, reject) => {
        const req = http.get('http://127.0.0.1:9222/json/version', response => {
          let body = ''; response.on('data', chunk => { body += chunk; });
          response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
        });
        req.setTimeout(1000, () => req.destroy(Error('Waiting for native WebView2 debugger'))); req.on('error', reject);
      });
      report.webview = version; return;
    } catch { await sleep(500); }
  }
  throw Error(`Native WebView2 debugger did not open\n${applicationLog}`);
}
async function request(method, route, body) {
  report.lastRequest = `${method} ${route}`;
  const json = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: 4444, path: route, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json), Connection: 'close' } }, response => {
      let result = ''; response.setEncoding('utf8'); response.on('data', chunk => { result += chunk; });
      response.on('end', () => {
        try {
          const data = JSON.parse(result);
          if (response.statusCode >= 400 || data.value?.error) throw Error(JSON.stringify(data.value));
          resolve(data.value);
        } catch (error) { reject(Error(`${method} ${route}: ${error.message}`)); }
      });
    });
    req.setTimeout(route === '/status' ? 2000 : 120000, () => req.destroy(Error(`${method} ${route}: native driver timed out`)));
    req.on('error', reject); req.end(json);
  });
}
const command = (method, route, body) => request(method, `/session/${session}${route}`, body);
const execute = (script, args = []) => command('POST', '/execute/sync', { script, args });
const asyncExecute = (script, args = []) => command('POST', '/execute/async', { script, args });
async function invoke(name, args = {}) {
  const result = await asyncExecute(`const done = arguments[arguments.length - 1]; window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(value => done({ value }), error => done({ error: String(error) }));`, [name, args]);
  if (result.error) throw Error(`${name}: ${result.error}`);
  return result.value;
}
async function waitFor(script, message, timeout = 20000, pending) {
  const deadline = Date.now() + timeout;
  let nextCheck = Date.now() + 1000;
  while (Date.now() < deadline) {
    if (await execute(`return Boolean(${script});`)) return;
    if (pending && Date.now() >= nextCheck) {
      await pending();
      nextCheck = Date.now() + 1000;
    }
    await sleep(200);
  }
  throw Error(`Timed out: ${message}`);
}
async function click(selector, { retryOnIntercept = true } = {}) {
  const element = await command('POST', '/element', { using: 'css selector', value: selector });
  const route = `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`;
  try { await command('POST', route, {}); }
  catch (error) {
    if (!retryOnIntercept || !error.message.includes('element click intercepted')) throw error;
    // Native scrolling can leave a target beneath the floating mini-player,
    // especially on displays with scaling. Keep the retry a real driver click.
    await execute(`document.querySelector(arguments[0]).scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });`, [selector]);
    await command('POST', route, {});
  }
}
async function keys(selector, text) {
  const element = await command('POST', '/element', { using: 'css selector', value: selector });
  await command('POST', `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/value`, { text });
}
async function clickText(text) {
  const element = await command('POST', '/element', { using: 'xpath', value: `//button[contains(., '${text}')]` });
  await command('POST', `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
}
async function screenshot(name) {
  const png = await command('GET', '/screenshot');
  await writeFile(path.join(evidence, `${name}.png`), Buffer.from(png, 'base64'));
}
async function check(name, test) {
  await test();
  const check = { name, passed: true };
  if (process.env.NANOMUSIC_VERIFY_POWER === '1') {
    const { stdout } = await promisify(execFile)('powercfg.exe', ['/getactivescheme'], { windowsHide: true });
    check.scheme = stdout.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)?.[0].toLowerCase();
    assert.ok(check.scheme, 'Power scheme unavailable');
  }
  report.checks.push(check);
  await writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`PASS ${name}`);
}
const longAudio = '.track-row[data-track-id$="000 回归歌曲.wav"] .track-main';
const shortAudio = '.track-row[data-track-id$="001 回归歌曲.wav"] .track-main';
const fixtureVideo = '.track-row[data-track-id$="999 视频回归.mp4"] .track-main';
async function nav(label) {
  const element = await command('POST', '/element', { using: 'xpath', value: `//nav[contains(@class, 'app-nav')]//button[contains(., '${label}')]` });
  await command('POST', `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
}
async function choosePlaylistTrack(title) {
  const element = await command('POST', '/element', { using: 'xpath', value: `//div[contains(@class, 'playlist-track-list')]//label[.//strong[text()='${title}']]//input` });
  await command('POST', `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
}
const windowVisible = () => invoke('plugin:window|is_visible', { label: 'main' });
const reveal = () => execute(`document.querySelector('.player-shell').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));`);
async function openPicker() {
  await reveal(); await click('.effect-control');
  await waitFor(`document.querySelector('.effect-picker:not(.is-closing)')`, 'effect picker opens');
  await waitFor(`document.activeElement?.matches('.effect-choice[aria-pressed="true"]')`, 'current effect receives focus');
  await sleep(450);
}
async function previewMetrics() {
  return execute(`return [...document.querySelectorAll('.effect-built-in-preview')].map(video => ({ src: video.getAttribute('src'), playing: !video.paused, time: video.currentTime, ready: video.readyState, muted: video.muted, width: video.videoWidth, height: video.videoHeight }));`);
}

async function verifyRecovery() {
  assert.equal(report.identifier, process.env.NANOMUSIC_RECOVERY_ID);
  const { probeRecovery } = await import('./extensions/recovery-probe.mjs');
  const result = await probeRecovery(async request => {
    const reply = await asyncExecute(`
      const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke('theme_repository', { request: arguments[0] })
        .then(value => done({ value }), fault => done({ fault }));`, [request]);
    if ('fault' in reply) throw reply.fault;
    return reply.value;
  }, recovery);
  report.recovery = { ...result, id: report.identifier, ...report.engine };
}

try {
  for (let attempt = 0; ; attempt++) {
    try { await request('GET', '/status'); break; }
    catch (error) { if (attempt >= 60) throw error; await sleep(500); }
  }
  // Attach to the actual host application without relying on DevToolsActivePort discovery.
  await startApplication();
  const created = await request('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'webview2', 'ms:edgeChromium': true, 'ms:edgeOptions': { debuggerAddress: '127.0.0.1:9222' } } } });
  session = created.sessionId;
  await command('POST', '/timeouts', { script: 30000, implicit: 5000, pageLoad: 30000 });
  await waitFor(`document.querySelector('.player-shell.is-windows')`, 'real Windows platform loads');
  report.desktop = await invoke('desktop_platform');
  assert.equal(report.desktop.platform, 'windows');
  assert.equal(report.desktop.isWindows, true);

  if (pluginOnly) {
    report.identifier = await invoke('plugin:app|identifier');
    assert.match(report.identifier, /^com\.nanomusic\.pluginqa\./);
    report.pid = application.pid;
    report.engine = await execute('return { platform: navigator.platform, userAgent: navigator.userAgent };');
  }
  if (recovery) await verifyRecovery();
  else await runDesktop();
  report.passed = true;
} catch (error) {
  report.passed = false; report.failure = error.stack; console.error(error);
  if (error.sourceState) report.sourceState = error.sourceState;
  await writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  try { report.nativeWindow = await nativeWindow(); } catch (nativeError) { report.nativeWindowError = nativeError.message; }
  if (session) {
    try { await screenshot('failure'); report.failureText = await execute('return document.body.innerText;'); } catch { /* Preserve original failure. */ }
  }
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(evidence, 'tauri-driver.log'), driverLog);
  await writeFile(path.join(evidence, 'application.log'), applicationLog);
  if (session) { try { await command('DELETE', ''); } catch { /* Driver may already be gone. */ } }
  driver.kill();
  // Windows close-to-tray intentionally retains the process; finish the isolated CI fixture.
  if (application?.pid && application.exitCode === null) {
    await promisify(execFile)('taskkill', ['/PID', String(application.pid), '/T', '/F'], { windowsHide: true });
  }
}

async function runDesktop() {
  if (!pluginOnly) await check('Chinese paths, native media scan and sidecar lyrics', async () => {
    const tracks = await invoke('scan_media_directory', { directory: library });
    assert.equal(tracks.length, 81);
    const first = tracks.find(track => track.path.endsWith('000 回归歌曲.wav'));
    assert.ok(first); assert.equal(first.durationMs, 600000);
    assert.match(await invoke('load_track_lyrics', { path: first.path }), /Windows 歌词验证/);
  });
  const readPreferences = () => asyncExecute(`
    const done = arguments[arguments.length - 1], open = indexedDB.open('nanomusic', 1);
    open.onsuccess = () => { const db = open.result, request = db.transaction('preferences').objectStore('preferences').getAll(); request.onsuccess = () => { db.close(); done(request.result); }; request.onerror = () => done({ error: String(request.error) }); };
    open.onerror = () => done({ error: String(open.error) });
  `);
  // Drain the initial preference transactions before replacing their values.
  // The Windows shell can become visible before those writes have completed.
  report.preferencesBeforeSeed = await readPreferences();
  const seeded = await asyncExecute(`
    const done = arguments[arguments.length - 1];
    const open = indexedDB.open('nanomusic', 1);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('preferences', 'readwrite'), store = tx.objectStore('preferences');
      for (const [key, value] of Object.entries({ language: 'en', hideDelay: null, artistImageOnline: false, volume: .1, visualMode: 'wave', theme: 'wave' })) store.put(value, key);
      tx.oncomplete = () => { db.close(); done(true); }; tx.onerror = () => done(false);
    }; open.onerror = () => done(false);
  `);
  assert.equal(seeded, true);
  report.preferencesAfterSeed = await readPreferences();
  assert.ok(report.preferencesAfterSeed.includes('en'), 'English preference is committed before refresh');
  await command('POST', '/refresh', {});
  report.preferencesAfterRefresh = await readPreferences();
  await writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await waitFor(`document.querySelector('.app-nav')?.textContent.includes('Settings')`, 'preferences and library reload');
  if (pluginOnly) {
    report.playback = await verifyPluginCandidate({
      evidence, check, invoke, execute, asyncExecute, waitFor, nav, click, clickText, keys, screenshot,
      chooseFolder: (directory, title) => nativeWindow('choose-folder', 1280, 820, directory, title),
      refresh: () => command('POST', '/refresh', {}),
      library, longAudio, playback, fixtureVideo, openPicker, onlineSource,
    });
  } else {
  // This VM has software graphics. Render the real themes at 5 fps for functional
  // UI checks; native video decoding and CSS transitions retain their own clocks.
  // This override is injected by the test only and is never part of the app bundle.
  report.ciAnimationFps = 5;
  await execute(`
    const request = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window);
    const jobs = new Map(); let sequence = 10000000;
    window.requestAnimationFrame = callback => {
      const id = ++sequence, job = { timer: 0, frame: 0 }; jobs.set(id, job);
      job.timer = setTimeout(() => { job.frame = request(time => { jobs.delete(id); callback(time); }); }, 200);
      return id;
    };
    window.cancelAnimationFrame = id => { const job = jobs.get(id); if (job) { clearTimeout(job.timer); if (job.frame) cancel(job.frame); jobs.delete(id); } else cancel(id); };
  `);
  await execute(`window.__regressionErrors = []; window.addEventListener('error', event => window.__regressionErrors.push(event.message)); window.addEventListener('unhandledrejection', event => window.__regressionErrors.push(String(event.reason))); const error = console.error.bind(console); console.error = (...args) => { window.__regressionErrors.push(args.map(String).join(' ')); error(...args); };`);

  await check('Home settings remains in the main right-hand content area', async () => {
    await nav('Settings'); await waitFor(`document.querySelector('.settings-page')`, 'settings page');
    assert.equal(await execute(`return Boolean(document.querySelector('.mac-settings-window, .mac-performance-settings'));`), false);
    assert.equal((await command('GET', '/window/handles')).length, 1);
    const bounds = await execute(`const nav = document.querySelector('.app-nav').getBoundingClientRect(), page = document.querySelector('.settings-page').getBoundingClientRect(); return { left: page.left, navRight: nav.right };`);
    assert.ok(bounds.left >= bounds.navRight);
  });
  await check('Visual resource types open and toggle through native clicks', async () => {
    const weToggle = '.wallpaper-engine-setting .setting-toggle';
    assert.equal(await execute(`return Boolean(document.querySelector('.visual-kind-filter'));`), false);
    await click(weToggle, { retryOnIntercept: false });
    const summary = '.visual-kind-filter summary';
    await waitFor(`document.querySelector(${JSON.stringify(summary)})`, 'wallpaper engine section expands');
    await click(summary, { retryOnIntercept: false });
    await waitFor(`document.querySelector('.visual-kind-filter[open]')`, 'visual type disclosure opens');

    const checkbox = '.visual-kind-filter-panel input[type="checkbox"]';
    const checked = await execute(`return document.querySelector(${JSON.stringify(checkbox)}).checked;`);
    await click(checkbox, { retryOnIntercept: false });
    await waitFor(`document.querySelector(${JSON.stringify(checkbox)}).checked === ${!checked}`, 'visual type changes');
    await click(checkbox, { retryOnIntercept: false });
    await waitFor(`document.querySelector(${JSON.stringify(checkbox)}).checked === ${checked}`, 'visual type restored');
    await click(summary, { retryOnIntercept: false });
    await waitFor(`document.querySelector('.visual-kind-filter:not([open])')`, 'visual type disclosure closes');
    await click(weToggle, { retryOnIntercept: false });
    await waitFor(`!document.querySelector('.visual-kind-filter')`, 'wallpaper engine section collapses');
  });
  await check('Theme configuration opens in the home content and retains the selected background', async () => {
    await nav('Interface Themes');
    await waitFor(`document.querySelector('.theme-settings-page .interface-theme-card[aria-pressed="true"]')`, 'interface theme configuration');
    assert.equal(await execute(`return document.querySelector('.theme-settings-page .interface-theme-card[aria-pressed="true"] strong').textContent;`), 'NanoMusic Default');
    assert.equal((await command('GET', '/window/handles')).length, 1);
    await screenshot('windows-theme-settings');
    await click('.theme-settings-page .extension-page-header button');
    await waitFor(`document.querySelector('.plugin-settings-page .theme-manager-toolbar .extension-primary')`, 'plugin manager opens in the same window');
    assert.equal(await execute(`
      const button = document.querySelector('.plugin-settings-page .theme-manager-toolbar .extension-primary');
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    `), true);
    assert.equal((await command('GET', '/window/handles')).length, 1);
    await screenshot('windows-plugin-settings');
    await nav('Settings');
    await waitFor(`document.querySelector('.settings-page .library-folder-actions')`, 'settings after theme configuration');
    assert.equal(await execute(`return document.querySelector('.settings-page .playback-visual-setting select').value;`), 'wave');
  });
  await check('The native folder chooser grants access to the imported Chinese-path music', async () => {
    // The production dialog grants asset scope; direct scan IPC alone must not bypass it.
    const chooser = nativeWindow('choose-folder');
    await click('.settings-page .library-folder-actions .primary-button');
    await chooser;
    await waitFor(`document.querySelector('.list-page') && document.querySelectorAll('.track-row').length === 81`, 'native folder import completes');
  });
  await nav('Songs'); await waitFor(`document.querySelectorAll('.track-row').length === 81`, 'library has all imported tracks');
  await check('List navigation uses compact controls and scrolls both ways', async () => {
    await waitFor(`document.querySelector('.list-float-nav')`, 'floating list controls');
    const size = await execute(`const rect = document.querySelector('.list-float-nav button').getBoundingClientRect(); return [rect.width, rect.height];`);
    assert.deepEqual(size, [28, 28]);
    await click('.list-float-nav button:last-child');
    await waitFor(`document.querySelector('.track-table').scrollTop > 500`, 'list bottom');
    const pinned = await execute(`
      const table = document.querySelector('.track-table'), header = table.querySelector('.track-header');
      const center = el => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return r.x + r.width / 2; };
      const row = table.querySelector('.track-row'), heart = row.querySelector('.heart').getBoundingClientRect();
      return { headerTop: header.getBoundingClientRect().top, tableTop: table.getBoundingClientRect().top, outerScroll: document.querySelector('.browse-content').scrollTop, shellTop: document.querySelector('.browse-shell').getBoundingClientRect().top, caption: getComputedStyle(document.querySelector('.window-chrome')).position, favoriteDelta: Math.abs(center(header.querySelector('.track-heading-favorite')) - heart.x - heart.width / 2), durationDelta: Math.abs(center(header.querySelector('.track-heading-duration')) - center(row.querySelector('.track-duration'))) };
    `);
    assert.ok(Math.abs(pinned.headerTop - pinned.tableTop) <= 1);
    assert.equal(pinned.outerScroll, 0); assert.ok(pinned.shellTop < 2); assert.equal(pinned.caption, 'fixed');
    assert.ok(pinned.favoriteDelta <= 1.5); assert.ok(pinned.durationDelta <= 1.5);
    report.listLayout = pinned;
    await screenshot('windows-list-navigation');
    await click('.list-float-nav button:first-child');
    await waitFor(`document.querySelector('.track-table').scrollTop < 2`, 'list top');
  });
  await check('Selecting songs and manual next retain the library page', async () => {
    await click(longAudio);
    await waitFor(`document.querySelector('.mini-controls button[aria-label="Pause"]')`, 'browse playback starts');
    const first = await execute(`return document.querySelector('.mini-player strong').textContent;`);
    assert.equal(await execute(`return Boolean(document.querySelector('.list-page'));`), true);
    await click('.mini-controls button[aria-label="Next"]');
    await waitFor(`document.querySelector('.mini-player strong').textContent !== ${JSON.stringify(first)}`, 'manual next changes song');
    assert.equal(await execute(`return Boolean(document.querySelector('.list-page'));`), true);
  });
  await check('The last song and its actions remain clear of the Windows player dock', async () => {
    await click('.list-float-nav button:last-child', { retryOnIntercept: false });
    const layout = await execute(`
      const table = document.querySelector('.track-table');
      const row = table.querySelector('.track-row:last-child');
      const dock = document.querySelector('.mini-player');
      const actions = [...row.querySelectorAll('button')];
      return {
        remainingScroll: table.scrollHeight - table.clientHeight - table.scrollTop,
        rowBottom: row.getBoundingClientRect().bottom,
        tableBottom: table.getBoundingClientRect().bottom,
        dockTop: dock.getBoundingClientRect().top,
        actionsReachable: actions.length === 3 && actions.every(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }),
      };
    `);
    assert.ok(Math.abs(layout.remainingScroll) <= 1, JSON.stringify(layout));
    assert.ok(layout.rowBottom < layout.tableBottom && layout.tableBottom < layout.dockTop, JSON.stringify(layout));
    assert.ok(layout.actionsReachable, JSON.stringify(layout));
    await click('.track-table .track-row:last-child .track-more-trigger', { retryOnIntercept: false });
    await waitFor(`document.querySelector('.track-more-menu.is-floating')`, 'last song menu');
    await keys('.track-more-menu button', '\uE00C');
    await waitFor(`!document.querySelector('.track-more-menu.is-floating')`, 'last song menu dismissed');
  });
  let regressionPlaylist;
  let playlistPaths;
  await check('Windows playlist creation persists songs and favorites in the native library', async () => {
    if (await execute(`return Boolean(document.querySelector('.mini-controls button[aria-label="Pause"]'));`)) await click('.mini-controls button[aria-label="Pause"]');
    await nav('Home'); await waitFor(`document.querySelector('.home-hero')`, 'home before playlist creation');
    await clickText('New Playlist');
    await waitFor(`document.querySelector('.playlist-dialog .playlist-track-list')`, 'playlist creator');
    await keys('.playlist-dialog-body > label > input', 'Windows 歌单回归');
    await keys('.playlist-dialog-body > label > textarea', '播放、收藏和统计保持完整');
    const choices = await execute(`return [...document.querySelectorAll('.playlist-track-list label strong')].map(el => el.textContent);`);
    assert.equal(choices.length, 81);
    assert.deepEqual(choices.sort().slice(0, 4), ['000 回归歌曲', '001 回归歌曲', '002 回归歌曲', '003 回归歌曲']);
    for (const title of ['000 回归歌曲', '001 回归歌曲', '002 回归歌曲']) await choosePlaylistTrack(title);
    await click('.playlist-dialog footer .primary-button');
    await waitFor(`!document.querySelector('.playlist-dialog') && [...document.querySelectorAll('.playlist-card strong')].some(el => el.textContent === 'Windows 歌单回归')`, 'saved playlist appears on home');
    regressionPlaylist = (await invoke('list_playlists')).find(item => item.title === 'Windows 歌单回归');
    assert.equal(regressionPlaylist.trackCount, 3);
    playlistPaths = (await invoke('get_playlist_tracks', { playlistId: regressionPlaylist.id })).map(track => track.path);
    assert.equal(playlistPaths.length, 3);
    assert.ok(playlistPaths.every(file => file.endsWith('.wav')));
    await clickText('Windows 歌单回归');
    await waitFor(`document.querySelector('.playlist-hero') && document.querySelectorAll('.track-row').length === 3`, 'playlist detail loads');
    await click('.track-row .heart');
    await waitFor(`document.querySelector('.track-row .heart.active')`, 'favorite updated in playlist');
    const favorites = (await invoke('get_playlist_tracks', { playlistId: regressionPlaylist.id })).filter(track => track.favorite);
    assert.equal(favorites.length, 1);
    assert.equal((await invoke('list_library')).find(track => track.path === favorites[0].path).favorite, true);
    await screenshot('windows-playlist-created');
  });
  await check('Windows playlist editing and source queue retain the playlist page', async () => {
    await click('.playlist-hero .list-actions > button:nth-child(2)');
    await waitFor(`document.querySelector('.playlist-edit-dialog')`, 'playlist editor');
    await keys('.playlist-edit-dialog input', '\uE009a\uE000Windows 歌单已编辑');
    await click('.playlist-edit-dialog footer .primary-button');
    await waitFor(`document.querySelector('.playlist-hero h1')?.textContent === 'Windows 歌单已编辑' && !document.querySelector('.playlist-dialog')`, 'playlist title saved');
    await click('.playlist-hero .list-actions > button:nth-child(3)');
    await waitFor(`document.querySelector('.playlist-tracks-dialog')`, 'playlist song picker');
    await choosePlaylistTrack('001 回归歌曲');
    await choosePlaylistTrack('003 回归歌曲');
    await click('.playlist-tracks-dialog footer .primary-button');
    await waitFor(`!document.querySelector('.playlist-dialog') && document.querySelectorAll('.track-row').length === 3`, 'playlist songs saved');
    const saved = await invoke('get_playlist_tracks', { playlistId: regressionPlaylist.id });
    assert.equal(saved.length, 3);
    assert.ok(saved.some(track => track.title === '003 回归歌曲'));
    assert.ok(!saved.some(track => track.title === '001 回归歌曲'));
    await click('.playlist-hero .list-actions > .primary-button');
    await waitFor(`document.querySelector('.mini-controls button[aria-label="Pause"]') && document.querySelector('.mini-player strong')?.textContent === '000 回归歌曲'`, 'playlist playback starts');
    await click('.mini-controls button[aria-label="Next"]');
    await waitFor(`document.querySelector('.mini-player strong')?.textContent === '002 回归歌曲'`, 'next follows the saved playlist');
    assert.equal(await execute(`return document.querySelector('.playlist-hero h1').textContent;`), 'Windows 歌单已编辑');
    await click('.mini-controls button[aria-label="Pause"]');
    const metadata = (await invoke('list_playlists')).find(item => item.id === regressionPlaylist.id);
    assert.equal(metadata.title, 'Windows 歌单已编辑');
    assert.equal(metadata.description, '播放、收藏和统计保持完整');
    await screenshot('windows-playlist-edited');
  });
  await check('Deleting a Windows playlist preserves music, favorites and listening statistics', async () => {
    const libraryBefore = await invoke('list_library');
    const range = await execute(`const start=new Date();start.setHours(0,0,0,0);const end=new Date(start);end.setDate(end.getDate()+1);return {startMs:start.getTime(),endMs:end.getTime(),dayBoundaries:[start.getTime(),end.getTime()]};`);
    const statsBefore = await invoke('get_playback_stats', range);
    await click('.playlist-hero .list-actions > button:nth-child(4)');
    await waitFor(`document.querySelector('.playlist-confirm-dialog')`, 'playlist deletion confirmation');
    await click('.playlist-delete-confirm');
    await waitFor(`document.querySelector('.home-hero') && !document.querySelector('.playlist-confirm-dialog')`, 'playlist deletion returns home');
    assert.ok(!(await invoke('list_playlists')).some(item => item.id === regressionPlaylist.id));
    assert.deepEqual(await invoke('get_playlist_tracks', { playlistId: regressionPlaylist.id }), []);
    const libraryAfter = await invoke('list_library');
    assert.equal(libraryAfter.length, libraryBefore.length);
    assert.deepEqual(libraryAfter.map(track => [track.path, track.favorite, track.playCount]), libraryBefore.map(track => [track.path, track.favorite, track.playCount]));
    assert.deepEqual(await invoke('get_playback_stats', range), statsBefore);
    assert.equal(await execute(`return Boolean(document.querySelector('.external-files-page'));`), false);
  });
  await check('Listening totals use real intervals rather than full song lengths', async () => {
    if (await execute(`return Boolean(document.querySelector('.mini-controls button[aria-label="Pause"]'));`)) {
      await click('.mini-controls button[aria-label="Pause"]');
    }
    // Native database fixtures are confined to this disposable Windows runner.
    // Multiple real artists and >8 songs make filtering and expansion meaningful.
    const tracks = (await invoke('list_library')).filter(track => track.mediaKind === 'audio')
      .sort((a, b) => a.title.localeCompare(b.title)).slice(0, 12);
    assert.equal(new Set(tracks.map(track => track.artist)).size, 3);
    const now = Date.now();
    let seededTime = 0;
    for (const [index, track] of tracks.entries()) {
      const startMs = now - (12 - index) * 10000;
      const duration = (index + 1) * 600;
      await invoke('record_playback', { path: track.path });
      await invoke('record_listening_segment', { path: track.path, startMs, endMs: startMs + duration });
      seededTime += duration;
    }
    const range = await execute(`const start=new Date();start.setHours(0,0,0,0);const end=new Date(start);end.setDate(end.getDate()+1);return {startMs:start.getTime(),endMs:end.getTime(),dayBoundaries:[start.getTime(),end.getTime()]};`);
    const stats = await invoke('get_playback_stats', range);
    assert.equal(stats.estimatedListeningTimeMs, 0);
    assert.ok(stats.totalListeningTimeMs >= seededTime);
    assert.ok(stats.totalListeningTimeMs < seededTime + 120000, 'no full 600-second song is counted on selection');
    assert.equal(stats.topTracks.length, stats.uniqueTracks);
    assert.equal(stats.dailyTrend.length, 1);
    assert.equal(stats.dailyTrend[0].dayKey, range.startMs);
    assert.equal(stats.dailyTrend[0].plays, stats.totalPlays);
    assert.equal(stats.dailyTrend[0].listeningTimeMs, stats.totalListeningTimeMs);
    report.listeningTotals = stats;
  });
  await check('Listening review filters, ranks, expands and replays without losing context', async () => {
    await nav('Stats'); await waitFor(`document.querySelector('.review-day.today')`, 'local listening journal');
    assert.equal(await execute(`return document.querySelectorAll('.review-day').length;`), 7);
    await click('.review-day.today');
    await waitFor(`document.querySelector('.review-day.today[aria-pressed="true"]') && document.querySelectorAll('.review-track-row').length === 8`, 'today songs');
    const selectedDay = await execute(`return [...document.querySelectorAll('.review-day')].indexOf(document.querySelector('.review-day.selected'));`);
    await click('.review-timeline .period-toggle button:last-child');
    await waitFor(`document.querySelector('.review-timeline .period-toggle button:last-child').getAttribute('aria-pressed') === 'true'`, 'play count metric');
    const counts = await execute(`return [...document.querySelectorAll('.review-row-data > strong')].map(item => Number.parseInt(item.textContent));`);
    assert.ok(counts.every((n,i) => !i || n <= counts[i-1]), 'songs rank by plays');
    await click('.review-expand');
    await waitFor(`document.querySelectorAll('.review-track-row').length >= 12`, 'expanded songs');
    await click('.review-expand');
    assert.equal(await execute(`return document.querySelectorAll('.review-track-row').length;`), 8);
    await click('.review-rank-tabs > div > button:last-child');
    await waitFor(`document.querySelectorAll('.review-artist-row').length === 3`, 'artist ranking');
    const artist = await execute(`return document.querySelector('.review-artist-row .review-track-meta > strong').textContent;`);
    await click('.review-artist-row');
    await waitFor(`document.querySelectorAll('.review-track-row').length === 4`, 'artist filter narrows songs');
    const artists = await execute(`return [...document.querySelectorAll('.review-track-meta > small')].map(item => item.textContent);`);
    assert.ok(artists.every(name => name === artist));
    await click('.review-replay');
    await waitFor(`document.querySelector('.mini-controls button[aria-label="Pause"]')`, 'review replay starts');
    const before = await execute(`return document.querySelector('.mini-player strong').textContent;`);
    await click('.mini-controls button[aria-label="Next"]');
    await waitFor(`document.querySelector('.mini-player strong').textContent !== ${JSON.stringify(before)}`, 'review manual next');
    assert.equal(await execute(`return [...document.querySelectorAll('.review-day')].indexOf(document.querySelector('.review-day.selected'));`), selectedDay);
    assert.equal(await execute(`return document.querySelector('.review-rankings h2').textContent;`), artist);
    await click('.mini-controls button[aria-label="Pause"]');
    await click('.review-rank-tabs > button');
    await waitFor(`document.querySelectorAll('.review-track-row').length === 8`, 'clear artist filter');
    await click('.review-day.today');
    assert.equal(await execute(`return document.querySelectorAll('.review-day.selected').length;`), 0);
    await screenshot('windows-listening-day-review');
  });
  await check('Listening calendar supports historical periods and the minimum window', async () => {
    await click('.review-period-controls .period-toggle button:last-child', { retryOnIntercept: false });
    await waitFor(`document.querySelectorAll('.review-day').length >= 28`, 'calendar month');
    assert.equal(await execute(`return document.querySelectorAll('.review-day.selected').length;`), 0);
    assert.equal(await execute(`return document.querySelector('.review-date-nav button:last-child').disabled;`), true);
    await nativeWindow('resize', 960, 640);
    await sleep(350);
    const bounds = await execute(`const review=document.querySelector('.listening-review').getBoundingClientRect();const content=document.querySelector('.browse-content');return {left:review.left,right:review.right,width:innerWidth,scroll:document.documentElement.scrollWidth,days:document.querySelectorAll('.review-day').length,contentWidth:content.clientWidth,contentScrollWidth:content.scrollWidth};`);
    assert.ok(bounds.left >= 208 && bounds.right <= bounds.width);
    assert.equal(bounds.scroll, bounds.width);
    assert.equal(bounds.contentScrollWidth, bounds.contentWidth);
    await screenshot('windows-listening-journal-960');
    await click('.review-date-nav button:first-child');
    await waitFor(`!document.querySelector('.review-date-nav button:last-child').disabled && document.querySelector('.review-empty')`, 'empty previous month');
    await click('.review-date-tools button:first-child');
    await waitFor(`document.querySelector('.review-date-nav button:last-child').disabled && document.querySelector('.review-day.today')`, 'return to current month');
    await click('.review-period-controls .period-toggle button:first-child');
    await waitFor(`document.querySelectorAll('.review-day').length === 7`, 'return to week');
    await nativeWindow('resize', 1280, 820);
    await screenshot('windows-listening-journal');
  });
  await check('Natural audio continuation keeps settings open', async () => {
    await nav('Songs'); await waitFor(`document.querySelector('.list-page')`, 'library');
    const before = '001 回归歌曲';
    const selected = (await invoke('list_library')).find(track => track.title === before);
    assert.equal(selected.durationMs, 10000);
    await click(shortAudio);
    await waitFor(`document.querySelector('.mini-player strong').textContent === ${JSON.stringify(before)} && document.querySelector('.mini-controls button[aria-label="Pause"]')`, '10-second audio starts');
    await nav('Settings'); await waitFor(`document.querySelector('.settings-page')`, 'settings before natural end');
    await waitFor(`document.querySelector('.mini-player strong').textContent !== ${JSON.stringify(before)}`, '10-second audio advances naturally', 20000);
    assert.equal(await execute(`return Boolean(document.querySelector('.settings-page'));`), true);
    report.naturalNext = { from: before, to: await execute(`return document.querySelector('.mini-player strong').textContent;`), durationMs: selected.durationMs, settingsRetained: true };
    await screenshot('windows-settings-natural-next');
  });
  await nav('Songs'); await waitFor(`document.querySelector('.list-page')`, 'library before explicit player opening');
  await click(longAudio);
  await click('.mini-player');
  await waitFor(`document.querySelector('.player-shell.is-player-page')`, 'explicit player opening');
  await check('Native WAV playback advances and exposes loaded lyrics', async () => {
    await waitFor(`Number(document.querySelector('.progress-wrap')?.getAttribute('aria-valuemax')) === 600`, 'audio metadata');
    await waitFor(`Number(document.querySelector('.progress-wrap')?.getAttribute('aria-valuenow')) > 1`, 'audio progress');
    assert.equal(await execute(`return document.querySelector('.play-button').getAttribute('aria-label');`), 'Pause');
  });
  await check('Home uses compact cards and continues the current track without resetting playback', async () => {
    const before = await execute(`return Number(document.querySelector('.progress-wrap').getAttribute('aria-valuenow'));`);
    await click('.top-actions button[aria-label="Home"]');
    await waitFor(`document.querySelector('.home-continue') && !document.querySelector('.player-page-layer')`, 'home playback action');
    const home = await execute(`
      const links = [...document.querySelectorAll('.app-nav .nav-button')];
      return {
        heroHeight: document.querySelector('.home-hero').getBoundingClientRect().height,
        labeledIcons: links.filter(link => link.querySelector('svg')).map(link => link.getAttribute('aria-label')),
        current: links.filter(link => link.getAttribute('aria-current') === 'page').length,
      };
    `);
    assert.ok(home.heroHeight <= 210);
    assert.deepEqual(home.labeledIcons, ['Home', 'Songs', 'Downloads', 'Stats', 'Interface Themes', 'Plugin Manager', 'Settings']);
    assert.equal(home.current, 1);
    await click('.home-continue');
    await waitFor(`document.querySelector('.player-shell.is-player-page')`, 'continue returns to player');
    assert.ok(await execute(`return Number(document.querySelector('.progress-wrap').getAttribute('aria-valuenow')) >= ${before - .15};`));
    assert.equal(await execute(`return document.querySelector('.play-button').getAttribute('aria-label');`), 'Pause');
  });
  await check('Player buttons preserve top and right margins at both window sizes', async () => {
    for (const [width, height] of [[1280, 820], [960, 640]]) {
      await nativeWindow('resize', width, height); await sleep(400); await reveal();
      const metrics = await execute(`const buttons = [...document.querySelectorAll('.top-actions .icon-only')].map(el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, right: r.right, reachable: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }; }); const chrome = document.querySelector('.window-chrome'); return { buttons, chromeDisplay: getComputedStyle(chrome).display, chromeBoxes: chrome.getClientRects().length, width: innerWidth, scroll: document.querySelector('.player-shell').scrollTop };`);
      assert.equal(metrics.buttons.length, 4);
      assert.equal(metrics.chromeDisplay, 'none'); assert.equal(metrics.chromeBoxes, 0);
      for (const button of metrics.buttons) { assert.equal(button.w, 34); assert.equal(button.h, 34); assert.ok(Math.abs(button.top - 12) <= 2); assert.ok(button.reachable); }
      assert.ok(Math.abs(metrics.width - metrics.buttons.at(-1).right - 20) <= 2);
      await click('.top-actions button[aria-label="Queue"]');
      await waitFor(`document.querySelector('.queue-drawer')`, 'queue opens below its trigger');
      const queue = await execute(`return { top: document.querySelector('.queue-drawer').getBoundingClientRect().top, actionsBottom: document.querySelector('.top-actions').getBoundingClientRect().bottom };`);
      assert.ok(queue.top >= queue.actionsBottom + 10);
      await click('.top-actions button[aria-label="Queue"]');
      await screenshot(`windows-player-layout-${width}`);
      assert.equal(metrics.scroll, 0);
    }
  });
  await check('Volume and lyric offset popovers work without persistent bars', async () => {
    assert.equal(await execute(`return Boolean(document.querySelector('.volume-control input'));`), false);
    await click('.volume-control > button');
    await waitFor(`document.querySelector('#volume-popover input')`, 'volume slider opens');
    await keys('#volume-popover input', '\uE014');
    await keys('#volume-popover input', '\uE00C');
    await waitFor(`!document.querySelector('#volume-popover')`, 'volume closes on Escape');
    await click('.lyric-offset-control > button');
    await click('#lyric-offset-popover button:last-child');
    assert.equal(await execute(`return document.querySelector('#lyric-offset-popover output').textContent;`), '+0.5s');
    await click('#lyric-offset-popover button:first-child');
    assert.equal(await execute(`return document.querySelector('#lyric-offset-popover output').textContent;`), '0.0s');
    const style = await execute(`const s = getComputedStyle(document.querySelector('#lyric-offset-popover button')); return { border: s.borderTopWidth, background: s.backgroundColor };`);
    assert.deepEqual(style, { border: '0px', background: 'rgba(0, 0, 0, 0)' });
    await keys('.lyric-offset-control > button', '\uE00C');
  });
  await check('Loop icon cycles through every mode', async () => {
    const labels = new Set();
    for (let i = 0; i < 4; i++) { labels.add(await execute(`return document.querySelector('.loop-control').title;`)); await click('.loop-control'); }
    assert.equal(labels.size, 4);
  });
  await check('All nine real built-in effects select, close and restore highlight', async () => {
    for (const id of ['spatial', 'ocean', 'wave', 'particles', 'spectrum', 'tunnel', 'earth', 'rain', 'prism']) {
      await openPicker();
      const selector = `.effect-choice:has([data-animated-effect="pkg/org.nanomusic.builtin/visual/${id}"])`;
      await execute(`document.querySelector(arguments[0]).scrollIntoView({ block: 'center' });`, [selector]);
      await sleep(150); await click(selector);
      await waitFor(`!document.querySelector('.effect-picker')`, `${id} auto-close`);
      await sleep(700);
      await screenshot(`effect-${id}`);
      await openPicker();
      const selected = await execute(`const el = document.querySelector('.effect-choice[aria-pressed="true"]'); const r = el.getBoundingClientRect(), parent = document.querySelector('.effect-picker-scroll').getBoundingClientRect(); return { id: el.querySelector('[data-animated-effect]').dataset.animatedEffect.split('/').pop(), focused: document.activeElement === el, visible: r.top >= parent.top && r.bottom <= parent.bottom, shadow: getComputedStyle(el.querySelector('.effect-thumbnail')).boxShadow };`);
      assert.equal(selected.id, id); assert.equal(selected.focused, true); assert.equal(selected.visible, true); assert.match(selected.shadow, /185, 149, 255/);
      await click('.effect-picker-close'); await waitFor(`!document.querySelector('.effect-picker')`, 'picker close');
    }
  });
  await check('H264 thumbnail decoding respects the two-player budget and releases sources', async () => {
    await nativeWindow('resize', 1280, 820);
    await openPicker();
    await execute(`document.querySelector('.effect-picker-scroll').scrollTop = 0;`);
    report.motionPreference = await execute(`return { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, hidden: document.hidden, codec: document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"') };`);
    report.beforeMotionOverride = await previewMetrics();
    if (report.motionPreference.reduced) {
      assert.equal(report.beforeMotionOverride.filter(video => video.src).length, 0, 'System reduced motion leaves posters without decoders');
      await command('POST', '/ms/cdp/execute', { cmd: 'Emulation.setEmulatedMedia', params: { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] } });
    }
    await writeFile(path.join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    await waitFor(`(() => { const active = [...document.querySelectorAll('.effect-built-in-preview[src]')]; return active.length > 0 && active.every(v => !v.paused && v.currentTime > .2 && v.readyState >= 2); })()`, 'real H264 frames decode');
    const metrics = await previewMetrics(); report.previewMetrics = metrics;
    assert.ok(metrics.filter(x => x.src).length <= 2);
    assert.ok(metrics.filter(x => x.playing).length <= 2);
    assert.ok(metrics.every(x => x.muted));
    assert.ok(metrics.filter(x => x.src).every(x => x.width === 224 && x.height === 224));
    await screenshot('animated-effect-picker');
    await keys('.effect-picker-search input', 'no-such-effect');
    await waitFor(`document.querySelector('.effect-picker-empty')`, 'search empty state');
    assert.equal((await previewMetrics()).length, 0);
    await keys('.effect-picker-search input', '\uE00C');
    await waitFor(`!document.querySelector('.effect-picker')`, 'Escape closes search panel');
    assert.equal((await previewMetrics()).length, 0);
  });
  // The CI animation clock delays both frames before the dock restore transition.
  const playerRestored = `(() => {
    const layer = document.querySelector('.player-shell.is-player-page .player-page-layer:not(.is-restoring, .is-minimizing)');
    return layer && layer.getAnimations().every(animation => !animation.pending && animation.playState !== 'running');
  })()`;
  await check('Queue and player settings share navigation without opening a second window', async () => {
    await click('.top-actions button[aria-label="Queue"]');
    await waitFor(`document.querySelector('.queue-drawer')`, 'queue opens');
    assert.match(await execute(`return document.querySelector('.queue-drawer').textContent;`), /回归歌曲/);
    await click('.queue-drawer header button');
    await click('.more-wrap > button'); await click('.more-menu button:first-child');
    await waitFor(`document.querySelector('.settings-page') && !document.querySelector('.player-page-layer')`, 'player settings');
    assert.equal((await command('GET', '/window/handles')).length, 1);
    await click('.mini-player'); await waitFor(playerRestored, 'restore player');
  });
  await check('Browse window controls maximize and restore while the player retains a single action row', async () => {
    await reveal(); await click('.top-actions button[aria-label="Home"]');
    await waitFor(`document.querySelector('.player-shell.is-browse-page')`, 'browse window controls');
    await click('.window-control:nth-child(2)');
    await waitFor(`document.querySelector('.window-control:nth-child(2)').getAttribute('aria-label') === 'Restore window'`, 'maximize');
    assert.equal(await invoke('plugin:window|is_maximized', { label: 'main' }), true);
    await click('.mini-player'); await waitFor(playerRestored, 'maximized player');
    assert.equal(await execute(`return getComputedStyle(document.querySelector('.window-chrome')).display;`), 'none');
    await reveal(); await click('.top-actions button[aria-label="Home"]');
    await waitFor(`document.querySelector('.player-shell.is-browse-page')`, 'browse restore control');
    await click('.window-control:nth-child(2)');
    await waitFor(`document.querySelector('.window-control:nth-child(2)').getAttribute('aria-label') === 'Maximize'`, 'restore');
    assert.equal(await invoke('plugin:window|is_maximized', { label: 'main' }), false);
    await click('.mini-player'); await waitFor(playerRestored, 'restored player');
  });
  await check('Dragging the empty player header moves the native window', async () => {
    const before = await nativeWindow();
    // DOM pointer actions cannot move a Windows HWND; exercise physical OS input.
    await nativeWindow('drag');
    const after = await nativeWindow();
    report.drag = { before, after };
    assert.ok(Math.abs(before.x - after.x) + Math.abs(before.y - after.y) > 5);
  });
  await check('Windows fullscreen remains usable with the effect picker', async () => {
    await reveal(); await click('.top-actions button[aria-label="Fullscreen"]');
    await waitFor(`document.fullscreenElement`, 'enter fullscreen');
    await openPicker();
    const right = await execute(`return innerWidth - document.querySelector('.top-actions').getBoundingClientRect().right;`);
    assert.ok(Math.abs(right - 20) < 2);
    await click('.effect-picker-close'); await waitFor(`!document.querySelector('.effect-picker')`, 'close fullscreen picker');
    await click('.top-actions button[aria-label="Fullscreen"]'); await waitFor(`!document.fullscreenElement`, 'exit fullscreen');
  });
  await check('Video playback retains controls and hides music-only effects', async () => {
    await click('.top-actions button[aria-label="Home"]');
    await waitFor(`document.querySelector('.app-nav')`, 'home'); await sleep(300); await nav('Songs');
    await click(fixtureVideo);
    await click('.mini-player');
    await waitFor(`document.querySelector('.video-player:not(.is-hidden)')?.readyState >= 2`, 'native WebView2 video');
    assert.equal(await execute(`return Boolean(document.querySelector('.effect-control, .lyric-offset-control'));`), false);
    assert.equal(await execute(`return document.querySelector('.video-player').error?.message ?? null;`), null);
    await screenshot('windows-video-player');
  });
  await check('Minimize and close buttons hide the native window without terminating the app', async () => {
    await reveal(); await click('.top-actions button[aria-label="Home"]');
    await waitFor(`document.querySelector('.player-shell.is-browse-page')`, 'browse caption controls');
    for (const selector of ['.window-control:first-child', '.window-control.close']) {
      await click(selector);
      const deadline = Date.now() + 10000;
      while (await windowVisible()) { if (Date.now() >= deadline) throw Error(`${selector} did not hide the native window`); await sleep(150); }
      await nativeWindow('show');
      assert.equal(await windowVisible(), true);
    }
  });
  report.errors = await execute(`return window.__regressionErrors;`);
  assert.deepEqual(report.errors, []);
  }
}
