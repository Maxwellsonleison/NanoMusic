import assert from 'node:assert/strict';
import { mkdir, readFile, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import limits from '../../src/extensions/contracts/plugin-api2-limits.json' with { type: 'json' };
import { verifyWebview2PluginBoundary } from './webview2-plugin-boundary.mjs';

// The caller has already attached WebDriver to the release candidate's real WebView2.
export async function verifyPluginCandidate({
  evidence, check, invoke, execute, asyncExecute, waitFor, nav, click, clickText, keys, screenshot,
  chooseFolder, refresh, library, longAudio, playback, fixtureVideo, openPicker, onlineSource,
}) {
  const repo = (op, values = {}) => invoke('theme_repository', { request: { op, ...values } });
  const snapshot = () => repo('snapshot');
  // Stop waiting when a worker has been isolated or a transfer has stopped.
  // Never include signed media URLs, task paths or lyrics in the diagnosis.
  const checkSource = (id, transfer = false) => async () => {
    const entry = (await snapshot()).state.packages.find(p => p.id === id);
    const task = transfer ? (await repo('audioTasks'))[0] : undefined;
    const unavailable = id === 'com.example.nanomusic.lrclib' && await execute(`return Boolean(${offline});`);
    if (!unavailable && entry?.enabled && !entry.quarantined && !entry.sourceRetry &&
        !['paused', 'attention'].includes(task?.state)) return;
    const sourceState = { id, enabled: entry?.enabled, quarantined: entry?.quarantined,
      retry: entry?.sourceRetry, transfer: task?.state, reason: unavailable ? 'SOURCE_UNAVAILABLE' : task?.reason };
    const error = new Error('Native source operation stopped: ' + JSON.stringify(sourceState));
    throw Object.assign(error, { sourceState });
  };
  async function install(name) {
    const file = path.join(evidence, 'packages', `${name}.nmplugin`);
    const staged = await repo('inspect', { path: file });
    const { state } = await snapshot();
    await repo('install', { revision: state.revision, ticket: staged.ticket });
    return staged.report;
  }
  async function enable(report) {
    const { plugin, digest } = report;
    const { state } = await snapshot();
    const args = { id: plugin.id, revision: state.revision };
    if (plugin.entry) {
      await repo('sourceEnable', { ...args, digest, domains: plugin.networkDomains ?? [], mediaDelivery: plugin.mediaDelivery ?? [] });
    } else {
      await repo('toggle', { ...args, enabled: true });
    }
    assert.equal((await snapshot()).state.packages.find(entry => entry.id === plugin.id).enabled, true);
  }
  const playing = `document.querySelector('.mini-controls button[aria-label="Pause"]')`;
  const progress = `Number(document.querySelector('.progress-wrap')?.getAttribute('aria-valuenow'))`;

  const blocked = onlineSource === 'blocked';
  const offline = `document.querySelector('.lyric-match-toolbar [role="status"]')?.textContent.includes('temporarily unavailable')`;
  const canContinue = `[...document.querySelectorAll('.plugin-audio-row button')].some(button => button.textContent === 'Continue' && !button.disabled)`;
  async function availableSources() {
    const { state } = await snapshot();
    assert.deepEqual(state.packages.map(p => p.id).sort(),
      ['com.example.nanomusic.bilibili-audio', 'com.example.nanomusic.lrclib']);
    for (const entry of state.packages) {
      assert.ok(entry.enabled && !entry.quarantined && !entry.sourceRetry && !entry.failures);
      const current = entry.versions.find(v => v.digest === entry.current);
      assert.ok(current.grants.length);
      if (entry.id.endsWith('bilibili-audio')) assert.ok(current.mediaGrants.length);
    }
    return state.revision;
  }
  async function pausedTask(attempt) {
    await waitFor(canContinue, 'manual resume after bounded retries', 45000);
    const tasks = await repo('audioTasks');
    assert.equal(tasks.length, 1);
    const [task] = tasks;
    assert.equal(task.state, 'paused');
    assert.equal(task.reason, 'MEDIA_TEMPORARY');
    assert.equal(task.downloaded, 0);
    assert.ok(!task.savedPath);
    const revision = await availableSources();
    const identifier = await invoke('plugin:app|identifier');
    assert.match(identifier, /^com\.nanomusic\.pluginqa\.closeout[0-9]+$/);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(process.env.APPDATA, identifier, 'extensions/state.sqlite'), { readOnly: true });
    try {
      const row = db.prepare('SELECT attempt, retries, partial, publication FROM audio_tasks WHERE id=?').get(task.id);
      assert.equal(row.attempt, attempt);
      assert.equal(row.retries, limits.downloadRetries);
      assert.equal(row.partial, null);
      assert.equal(row.publication, null);
      return { task: task.id, reason: task.reason, revision, attempt, retries: row.retries };
    } finally {
      db.close();
    }
  }
  if (onlineSource === 'blocked-restart') {
    const previous = JSON.parse(await readFile(path.join(evidence, '..', 'report.json'), 'utf8'));
    assert.ok(previous.passed && previous.mode === 'blocked');
    await check('Restart retains grants, paused download and unchanged track', async () => {
      await nav('Downloads');
      assert.deepEqual(await pausedTask(1), previous.playback);
      const tracks = await invoke('list_library');
      assert.equal(tracks.length, 1);
      assert.equal(await invoke('load_track_lyrics', { path: tracks[0].path }), null);
    });
    await check('Explicit continue retries the same task without quarantining the source', async () => {
      await clickText('Continue');
      // A temporarily disabled Continue button is not evidence of a new attempt.
      await waitFor(`[...document.querySelectorAll('.plugin-audio-row button')].some(button => button.textContent === 'Pause')`,
        'resumed transfer started');
      assert.deepEqual(await pausedTask(2), { ...previous.playback, attempt: 2 });
    });
    return { ...previous.playback, attempt: 2 };
  }

  await check('Windows plugin candidate uses an empty isolated repository', async () => {
    assert.match(await invoke('plugin:app|identifier'), /^com\.nanomusic\.pluginqa\./);
    const { state, runtime } = await snapshot();
    assert.equal(runtime.pluginCapabilities.audioSources, true);
    assert.deepEqual(state.packages, []);
    assert.deepEqual(await invoke('list_library'), []);
    const diagnosticsDenied = /Scene diagnostics require a diagnostic build/;
    await assert.rejects(invoke('list_scene_asset_roots'), diagnosticsDenied);
    await assert.rejects(invoke('add_scene_asset_root', { directory: library }), diagnosticsDenied);
    await assert.rejects(invoke('remove_scene_asset_root', { directory: library }), diagnosticsDenied);
    await assert.rejects(invoke('write_scene_trace', { trace: {} }), diagnosticsDenied);
    await assert.rejects(invoke('write_acceptance_artifact', {
      sceneId: 'production', fileName: 'trace.json', contents: [],
    }), diagnosticsDenied);
    const legacyDenied = /Use an enabled audio source in Plugin Audio Downloads/;
    await assert.rejects(invoke('resolve_bilibili_video', { input: 'invalid input' }), legacyDenied);
    await assert.rejects(invoke('resume_bilibili_download', { id: 'missing' }), legacyDenied);
    await assert.rejects(invoke('retry_bilibili_download', { id: 'missing' }), legacyDenied);
    await assert.rejects(invoke('start_bilibili_download', {
      task: { id: 'fixture', bvid: '', cid: 0, page: 0, title: '', artist: '', duration: 0,
        quality: '', format: 'invalid', status: 'queued', progress: 0, speedBps: 0,
        downloadedBytes: 0, createdAtMs: 0 },
      settings: {},
    }), legacyDenied);
  });

  let harbor, lyrics, audio;
  await check('The bundled Bilibili extension and two archives install and authorize in real workers', async () => {
    harbor = await install('harbor');
    lyrics = await install('lrclib');
    await refresh();
    await waitFor(`document.querySelector('.app-nav')?.textContent.includes('Plugin Manager')`, 'plugin manager navigation');
    await nav('Plugin Manager');
    await clickText('Install bundled Bilibili Audio');
    await waitFor(`document.querySelector('.theme-import-review')?.textContent.includes('Bilibili Audio')`, 'bundled extension preview');
    await clickText('Confirm install');
    await waitFor(`document.querySelectorAll('.plugin-package-row').length === 3`, 'three installed plugin cards');
    const installed = await snapshot();
    const bundled = installed.state.packages.find(entry => installed.runtime.bundledPackages.some(pkg => pkg.digest === entry.current));
    assert.equal(bundled.enabled, false);
    assert.deepEqual(bundled.versions[0].grants, []);
    audio = installed.reports[bundled.current];
    for (const report of [harbor, lyrics, audio]) await enable(report);
    await refresh();
    await nav('Plugin Manager');
    await screenshot('windows-plugin-manager');
  });

  await check('A sandboxed WebView2 frame cannot disable the enabled Harbor plugin', async () => {
    const { state } = await snapshot();
    await verifyWebview2PluginBoundary({ evidence, invoke, asyncExecute,
      id: harbor.plugin.id, revision: state.revision });
  });

  let track;
  await check('Theme selection and fallback preserve the playing track', async () => {
    await nav('Settings');
    await waitFor(`document.querySelector('.settings-page .library-folder-actions .primary-button')`, 'music folder action');
    assert.equal(await execute(`return Boolean(document.querySelector('[data-settings-section="scene"]'));`), false);
    const chooser = chooseFolder(library, 'Choose Music Folder');
    await Promise.all([chooser, click('.settings-page .library-folder-actions .primary-button')]);
    await nav('Songs');
    await waitFor(`document.querySelector(${JSON.stringify(longAudio)})`, 'isolated WAV imported');
    track = (await invoke('list_library')).find(item => item.path.endsWith('000 回归歌曲.wav'));
    assert.ok(track?.path.endsWith('000 回归歌曲.wav'));
    await click(longAudio);
    await waitFor(playing, 'fixture starts playing');
    const title = await execute(`return document.querySelector('.mini-player strong').textContent;`);
    await nav('Interface Themes');
    await waitFor(`document.querySelectorAll('.interface-theme-card').length === 2`, 'Harbor available');
    await click('.interface-theme-card:last-child');
    await waitFor(`document.querySelector('.player-shell[data-interface-theme]')`, 'Harbor applied');
    await nav('Plugin Manager');
    await clickText('Harbor');
    await click('.plugin-card-heading > button');
    await waitFor(`!document.querySelector('.player-shell[data-interface-theme]')`, 'default theme restored');
    await click('.plugin-package .plugin-card-details summary');
    await clickText('Uninstall extension');
    await waitFor(`document.querySelectorAll('.plugin-package-row').length === 2`, 'Harbor uninstalled');
    assert.equal((await snapshot()).state.desired.skin, null);
    assert.equal(await execute(`return document.querySelector('.mini-player strong').textContent;`), title);
    assert.equal(await execute(`return Boolean(${playing});`), true);
  });

  const evidencePlayback = {};
  const beforeFailure = blocked && await availableSources();
  if (playback) {
    await check('Prism displays synchronized local lyrics during real playback', async () => {
      assert.match(await invoke('load_track_lyrics', { path: track.path }), /Windows 歌词验证/);
      await click('.mini-player');
      await openPicker();
      const selector = '.effect-choice:has([data-animated-effect="pkg/org.nanomusic.builtin/visual/prism"])';
      await execute("document.querySelector(arguments[0]).scrollIntoView({ block: 'center' });", [selector]);
      await click(selector);
      const canvas = '.visual-layer canvas.visual-canvas[aria-label="播放继续"]';
      await waitFor(`!document.querySelector('.effect-picker') && document.querySelector('${canvas}')?.width > 0`, 'Prism renders the active line');
      evidencePlayback.lyric = await execute(`return document.querySelector('${canvas}').getAttribute('aria-label');`);
      await screenshot('windows-prism');
      await click('.top-actions button[aria-label="Home"]');
      await waitFor("document.querySelector('.app-nav')", 'return from Prism');
    });
    await check('Real audio downloads page loads the authorized source and the empty ledger', async () => {
      await nav('Downloads');
      await waitFor("document.querySelector('.plugin-audio-controls select')", 'audio source list');
      const source = `${audio.plugin.id}/${audio.plugin.contributions[0].id}`;
      const options = await execute("return [...document.querySelector('.plugin-audio-controls select').options].map(option => option.value);");
      assert.ok(options.includes(source));
      assert.deepEqual(await repo('audioTasks'), []);
      evidencePlayback.source = source;
    });
  } else {
    if (onlineSource !== 'downloads') await check(blocked ? 'Denied lyric lookup remains retryable and leaves local lyrics unchanged' : 'LRCLIB search, preview and save work from the English player dialog', async () => {
      assert.equal(await invoke('load_track_lyrics', { path: track.path }), null);
      await click('.mini-player');
      await waitFor(`document.querySelector('.player-page-layer:not(.is-restoring) .lyric-match-button')`, 'lyrics action in the player');
      await click('.lyric-match-button');
      await waitFor(`document.querySelector('.lyric-match-dialog[aria-label="Match lyrics"] .lyric-source-choice select')`, 'English lyrics dialog');
      const source = `${lyrics.plugin.id}/${lyrics.plugin.contributions[0].id}`;
      await execute(`
        const select = document.querySelector('.lyric-source-choice select');
        select.value = arguments[0];
        if (!select.value) throw Error('LRCLIB is missing from the source selector');
        select.dispatchEvent(new Event('change', { bubbles: true }));
      `, [source]);
      await keys('.lyric-match-fields input[name="artist"]', '\uE009a\uE000Jonathan Coulton');
      await keys('.lyric-match-fields input[name="title"]', '\uE009a\uE000Still Alive');
      await click('.lyric-match-toolbar .primary-button');
      if (blocked) {
        await waitFor(offline, 'temporary lyrics failure');
        // Reset the dialog message so the previous error cannot satisfy the retry.
        await execute(`document.querySelector('.lyric-source-choice select').dispatchEvent(new Event('change', { bubbles: true }));`);
        await waitFor(`!(${offline})`, 'cleared lyric error');
        await click('.lyric-match-toolbar .primary-button');
        await waitFor(offline, 'retried lyric lookup');
        assert.equal(await availableSources(), beforeFailure);
        assert.equal(await invoke('load_track_lyrics', { path: track.path }), null);
        await click('.lyric-match-dialog header button');
        await waitFor(`!document.querySelector('.lyric-match-dialog')`, 'lyrics closed');
        await click('.top-actions button[aria-label="Home"]');
        await waitFor(`!document.querySelector('.player-page-layer')`, 'return to browse pages');
        return;
      }
      await waitFor(`document.querySelector('.lyric-match-results article button')?.textContent.trim() === 'Preview lyrics'`, 'LRCLIB candidates', 30000, checkSource(lyrics.plugin.id));
      await click('.lyric-match-results article button');
      await waitFor(`document.querySelector('.lyric-source-preview p')`, 'native lyrics preview', 30000, checkSource(lyrics.plugin.id));
      const lines = await execute(`return [...document.querySelectorAll('.lyric-source-preview p')].map(p => p.textContent).filter(Boolean);`);
      assert.ok(lines.length > 0);
      assert.equal(await invoke('load_track_lyrics', { path: track.path }), null);
      await screenshot('windows-plugin-lyrics-preview');
      await clickText('Apply to current track');
      await waitFor(`!document.querySelector('.lyric-match-dialog')`, 'lyrics applied and dialog closed');
      const stored = await invoke('load_track_lyrics', { path: track.path });
      assert.match(stored, /\[\d+:\d+/);
      assert.ok(lines.some(line => stored.includes(line)));
      evidencePlayback.lyricsSaved = true;
      await click('.top-actions button[aria-label="Home"]');
      await waitFor(`!document.querySelector('.player-page-layer')`, 'return to browse pages');
    });

    if (onlineSource !== 'lyrics') await check(blocked ? 'Denied media stays paused without revoking either grant' : 'Bilibili audio resolves, saves through the native chooser and is explicitly imported', async () => {
      const directory = path.join(evidence, 'downloads');
      await mkdir(directory, { recursive: true });
      await nav('Downloads');
      await waitFor(`document.querySelector('.plugin-audio-page')`, 'plugin downloader opens');
      const source = `${audio.plugin.id}/${audio.plugin.contributions[0].id}`;
      await execute(`
        const select = document.querySelector('.plugin-audio-controls select');
        select.value = arguments[0];
        select.dispatchEvent(new Event('change', { bubbles: true }));
      `, [source]);
      await keys('input[aria-label="Media link or ID"]', 'BV1GJ411x7h7');
      await clickText('Resolve');
      await waitFor(`document.querySelector('.plugin-audio-row input[type="checkbox"]')`, 'public audio item', 30000, checkSource(audio.plugin.id));
      await clickText('Select all resolved items');
      await Promise.all([chooseFolder(directory, 'Choose Audio Download Folder'), clickText('Choose folder and review')]);
      await waitFor(`document.querySelector('.plugin-audio-review')`, 'native folder approved');
      await clickText('Confirm and start');
      if (blocked) {
        Object.assign(evidencePlayback, await pausedTask(1));
        assert.equal(evidencePlayback.revision, beforeFailure);
        assert.equal(await execute(`return Boolean(${playing});`), true);
        return;
      }
      await waitFor(`[...document.querySelectorAll('.plugin-audio-row button')].some(button => button.textContent === 'Add to library')`, 'native audio publication', 90000, checkSource(audio.plugin.id, true));
      const [task] = await repo('audioTasks');
      assert.equal(task.state, 'completed');
      assert.equal(path.extname(task.savedPath), '.m4a');
      assert.equal(path.dirname(await realpath(task.savedPath)), await realpath(directory));
      assert.equal((await stat(task.savedPath)).size, task.downloaded);
      const media = await open(task.savedPath, 'r');
      try {
        const header = Buffer.alloc(8);
        await media.read(header, 0, header.length, 0);
        assert.equal(header.toString('ascii', 4), 'ftyp');
      } finally {
        await media.close();
      }
      await clickText('Add to library');
      await waitFor(`[...document.querySelectorAll('.plugin-audio-row button')].some(button => button.textContent === 'Imported')`, 'explicit import completed');
      assert.equal((await invoke('list_library')).length, 2);
      evidencePlayback.downloadedBytes = task.downloaded;
      await screenshot('windows-plugin-download');
    });

  }

  if (blocked) return evidencePlayback;
  await check('A staged update keeps the existing track running and leaves other sources enabled', async () => {
    // Read actual playback progress on the full player before and after the update.
    await click('.mini-player');
    await waitFor(`${progress} > 1`, 'playback progress before upgrade');
    const before = await execute(`return ${progress};`);
    const candidate = await install('bilibili-next');
    const { state } = await snapshot();
    const target = {id: audio.plugin.id, digest: candidate.digest, revision: state.revision};
    const {reviewId} = await repo('pluginUpdateSettings', target);
    const updated = await repo('pluginUpdate', {
      ...target, reviewId,
      domains: candidate.plugin.networkDomains, mediaDelivery: candidate.plugin.mediaDelivery,
    });
    assert.equal(updated.state.packages.find(entry => entry.id === audio.plugin.id).current, candidate.digest);
    assert.equal(updated.state.packages.find(entry => entry.id === lyrics.plugin.id).enabled, true);
    await waitFor(`${progress} > ${before}`, 'playback progresses after upgrade');
    evidencePlayback.upgraded = candidate.digest;
    evidencePlayback.before = before;
    evidencePlayback.after = await execute(`return ${progress};`);
  });

  if (playback) {
    await check('Local video advances and suppresses music-only effects', async () => {
      await click('.top-actions button[aria-label="Home"]');
      await waitFor("document.querySelector('.app-nav')", 'return to songs');
      await nav('Songs');
      await click(fixtureVideo);
      await click('.mini-player');
      const video = "document.querySelector('.video-player:not(.is-hidden)')";
      await waitFor(`${video}?.readyState >= 2 && !${video}.paused && ${video}.currentTime > 0.25`, 'video advances');
      assert.equal(await execute("return Boolean(document.querySelector('.effect-control, .lyric-offset-control'));"), false);
      evidencePlayback.videoTime = await execute(`return ${video}.currentTime;`);
      await screenshot('windows-plugin-video');
    });
  }
  return evidencePlayback;
}
