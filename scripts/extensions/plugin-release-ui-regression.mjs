// Production frontend routing with stubbed IPC. Native bundle and Worker tests are separate.
import assert from 'node:assert/strict';
import { runnerImport } from 'vite';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const option = name => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
const playwright = await import(option('--playwright') ? pathToFileURL(path.resolve(option('--playwright'))).href : 'playwright');
const engine = option('--engine') ?? 'chromium';
assert.ok(['chromium','webkit'].includes(engine));
const platform = option('--platform') ?? 'macos';
assert.ok(['macos', 'windows'].includes(platform));
const isWindows = platform === 'windows';
const dist = path.join(root, 'dist');
const { module: { BUILT_IN_THEMES } } = await runnerImport(
  path.join(root, 'src/extensions/registry/builtInThemes.ts'), { configFile: false },
);
// No retired parser, version editor or preset controls in production, including lazy chunks.
const assets = path.join(dist, 'assets');
for (const name of await readdir(assets)) {
  if (!name.endsWith('.js')) continue;
  const source = await readFile(path.join(assets, name), 'utf8');
  assert.doesNotMatch(source, /Theme(?:Manifest|Skin|Visual|Lyrics|Migration|ControlSkin|Effect)V[12]|Save permissions & parameters|Extension Presets|lyrics-template|assetChunkBytes|sessionTtlMs|openPlayback|playbackFailed|playbackResult|data-plugin-effect|data-plugin-lyrics/,
    'Retired playback schema or resource session in ' + name);
}
const report = {
  digest: 'production-ui-fixture',
  files: [],
  plugin: JSON.parse(await readFile(path.join(root, 'examples/plugins/bilibili-audio/manifest.json'), 'utf8')),
};
report.plugin.permissions.required.push('settings.own');
report.plugin.settings.fields.push({id:'compact',label:{en:'Compact'},type:'boolean',default:false});
report.plugin.settings.fields.push({id:'gain',label:{en:'Gain'},type:'number',default:3,min:0,max:6});
const lyricsReport = {
  digest: 'production-ui-lyrics',
  files: [],
  plugin: JSON.parse(await readFile(path.join(root, 'examples/plugins/lrclib/manifest.json'), 'utf8')),
};
const themeReport = {
  digest: 'production-ui-theme',
  files: [],
  plugin: JSON.parse(await readFile(path.join(root, 'examples/plugins/harbor/manifest.json'), 'utf8')),
};
themeReport.plugin.contributions[0].background = 'icon.png';
const updateReport = {
  ...report,
  digest: 'production-ui-update',
  plugin: {...report.plugin,version:'1.2.0'},
};
const iconUrl = 'data:image/png;base64,' + (await readFile(path.join(root, 'examples/plugins/harbor/icon.png'))).toString('base64');
const sampleRate = 8000;
const audioSamples = (option('--host-repository') ? 120 : 25) * sampleRate;
const fixtureAudio = Buffer.alloc(44 + 2 * audioSamples);
fixtureAudio.write('RIFF', 0);
fixtureAudio.writeUInt32LE(fixtureAudio.length - 8, 4);
fixtureAudio.write('WAVEfmt ', 8);
fixtureAudio.writeUInt32LE(16, 16);
fixtureAudio.writeUInt16LE(1, 20);
fixtureAudio.writeUInt16LE(1, 22);
fixtureAudio.writeUInt32LE(sampleRate, 24);
fixtureAudio.writeUInt32LE(sampleRate * 2, 28);
fixtureAudio.writeUInt16LE(2, 32);
fixtureAudio.writeUInt16LE(16, 34);
fixtureAudio.write('data', 36);
fixtureAudio.writeUInt32LE(audioSamples * 2, 40);
for (let index = 0; index < audioSamples; index++) {
  fixtureAudio.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 220 / sampleRate) * 2400), 44 + index * 2);
}
const playbackPath = '/qa-renderer-audio.wav';
const server = createServer(async (request,response) => {
  try {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/qa-preferences') return response.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html>');
    if (pathname === playbackPath) {
      const headers = {'Content-Type':'audio/wav','Accept-Ranges':'bytes'};
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
      if (!range) return response.writeHead(200,{...headers,'Content-Length':fixtureAudio.length}).end(fixtureAudio);
      const first = Number(range[1]);
      const last = Math.min(range[2] ? Number(range[2]) : fixtureAudio.length - 1, fixtureAudio.length - 1);
      if (first > last) return response.writeHead(416,{'Content-Range':`bytes */${fixtureAudio.length}`}).end();
      const bytes = fixtureAudio.subarray(first,last + 1);
      return response.writeHead(206,{
        ...headers,'Content-Length':bytes.length,'Content-Range':`bytes ${first}-${last}/${fixtureAudio.length}`,
      }).end(bytes);
    }
    const file = path.resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(dist + path.sep)) return response.writeHead(403).end();
    const mime = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm'}[path.extname(file)];
    if (mime) response.setHeader('Content-Type', mime);
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await playwright[engine].launch({ headless:true });
  const repository = option('--host-repository');
  const scenarios = repository ? [[true, "host"]] : [
    [false], ["updates-only"], [true], ["unknown"],
    [false, "failure"], ["updates-only", "failure"], [true, "audio-only-failure"], [true, "failure"],
    [false, "delay"], ["updates-only", "delay"], [true, "audio-only-delay"], [true, "delay"],
    [true, "archive"], [true, "readiness"], [true, "availability"], [true, "bundled-update"],
  ];
  for (const [enabled, scenario = "normal"] of scenarios) {
    const context = await browser.newContext({ viewport:{width:1280,height:820},
      userAgent: `Mozilla/5.0 (${isWindows ? 'Windows NT 10.0; Win64; x64' : 'Macintosh; Intel Mac OS X 10_15_7'}) ${engine === 'webkit'
        ? 'AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'
        : 'AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36'}` });
    const page = await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.addInitScript(({enabled,scenario,report,lyricsReport,themeReport,updateReport,iconUrl,platform,isWindows,playbackPath})=>{
      const requests=[];
      const callbacks = new Map();
      let snapshotListener;
      if (scenario === "host") window.__qaPublishHost = payload => snapshotListener({payload});
      let expiryListener;
      let stageExpiryListener;
      let bundledPreview = 0;
      const quality = {id:'aac-30280',label:'AAC',format:'m4a'};
      const item = {id:'opaque-host-item',title:'Bilibili QA media',artist:'QA',qualities:[quality]};
      const version = (fixture, approved = false) => ({digest:fixture.digest,version:fixture.plugin.version,
        settings:Object.fromEntries(fixture.plugin.settings.fields.map(field=>[field.id,field.default])),
        grants:approved ? fixture.plugin.networkDomains ?? [] : [],
        mediaGrants:approved ? fixture.plugin.mediaDelivery ?? [] : []});
      const entry = (fixture, active) => ({id:fixture.plugin.id,api2:true,enabled:active,current:fixture.digest,
        previous:null,candidate:null,versions:[version(fixture,active)],failures:0,quarantined:false,lastError:null});
      const snapshot = {
        state:{schemaVersion:1,revision:1,generation:0,packages:[],
          desired:null,safeMode:false,recovery:null,journal:null},
        reports:{},readOnly:false,runtime:{staging:0,sessionId:"browser",sequence:0,
          stopping:[],updating:[],deferredRecovery:[],
          pluginCapabilities:enabled === "unknown" ? {updates:false,audioSources:false,downloadMode:"unavailable"} : {
            updates:enabled !== false && !scenario.startsWith("audio-only"), audioSources:enabled === true, downloadMode:enabled === true ? "plugin" : "legacy",
          },
          bundledPackages:[]},
      };
      if (scenario === "archive") {
        const versions = [1, 2].map(format => {
          const digest = "archived-" + format;
          snapshot.reports[digest] = {digest, files:[], archivedFormat:format};
          return {digest,version:format + ".0.0",grants:[],settings:{},settingsVersion:1,prepared:true};
        });
        snapshot.state.packages.push({
          id:"dev.old",enabled:false,current:"archived-1",previous:null,candidate:"archived-2",
          versions,failures:0,quarantined:false,lastError:null,
        }, entry(themeReport,true));
        snapshot.reports[themeReport.digest] = themeReport;
        snapshot.state.desired = {
          schemaVersion:2,skin:{kind:"skin",packageId:themeReport.plugin.id,id:"harbor"},
          effect:{kind:"effect",packageId:"dev.gone",id:"glow"},lyrics:null,
          enabled:{skin:true,effect:false,lyrics:true},preset:null,
        };
      }
      if (scenario === "bundled-update") {
        const old = {...report,digest:"bundled-old",plugin:{...report.plugin,version:"1.0.0"}};
        snapshot.state.packages.push(entry(old,false));
        snapshot.reports[old.digest] = old;
      }
      if (scenario === "availability") {
        snapshot.state.packages.push(entry(report,true));
        snapshot.reports[report.digest] = report;
        window.__qaSetEnabled = enabled => {
          snapshot.state.packages[0].enabled = enabled;
          snapshot.state.packages[0].sourceEpoch = snapshot.state.revision + 1;
          snapshotListener({payload:publish()});
        };
      }
      if (scenario === "readiness") {
        snapshot.state.packages.push(entry(report,false),entry(lyricsReport,true));
        snapshot.reports[report.digest] = report;
        snapshot.reports[lyricsReport.digest] = lyricsReport;
      }
      if (enabled === false) {
        snapshot.state.packages.push(entry(report, false));
        snapshot.reports[report.digest] = report;
      }
      if (enabled === "updates-only") {
        const candidate = { ...themeReport, digest:"theme-update", plugin:{...themeReport.plugin, version:"2.0.0"} };
        const installed = entry(themeReport, true);
        installed.candidate = candidate.digest;
        installed.versions.push(version(candidate));
        snapshot.state.packages.push(installed);
        snapshot.reports[themeReport.digest] = themeReport;
        snapshot.reports[candidate.digest] = candidate;
      }
      const readSnapshot = () => {
        if (enabled === true) {
          const installed = snapshot.state.packages.find(pkg=>pkg.id===report.plugin.id);
          const action = !installed ? "install"
            : installed.current === "bundled-old" && !installed.candidate ? "update" : null;
          snapshot.runtime.bundledPackages = [{id:report.plugin.id,name:report.plugin.name,
            version:report.plugin.version,digest:report.digest,action}];
        }
        snapshot.runtime.sequence++;
        return structuredClone(snapshot);
      };
      const publish = () => {
        snapshot.state.revision += 1;
        return readSnapshot();
      };
      if (enabled === true) {
        const images = {live:new Set(),created:0,released:0};
        const createObjectURL = URL.createObjectURL.bind(URL);
        const revokeObjectURL = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = object => {
          const url = createObjectURL(object);
          if (object instanceof Blob && /^image\/(png|webp|jpeg)$/.test(object.type)) {
            images.live.add(url);
            images.created += 1;
          }
          return url;
        };
        URL.revokeObjectURL = url => {
          revokeObjectURL(url);
          if (images.live.delete(url)) images.released += 1;
        };
        window.__qaInterfaceImages = images;
        const audio = [];
        const draws = new WeakMap();
        const setups = new WeakMap();
        window.Audio = new Proxy(window.Audio, {
          construct(target, args) {
            const media = Reflect.construct(target, args);
            const sample = { media, loads: 0 };
            media.addEventListener('loadstart', () => { sample.loads++; });
            audio.push(sample);
            return media;
          },
        });
        const clearRect = CanvasRenderingContext2D.prototype.clearRect;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
          if (this.canvas.matches('.spectrum-ring-canvas')) draws.set(this.canvas, (draws.get(this.canvas) ?? 0) + 1);
          return clearRect.apply(this, args);
        };
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (...args) {
          if (this.matches('.spectrum-ring-canvas')) setups.set(this, (setups.get(this) ?? 0) + 1);
          return getContext.apply(this, args);
        };
        window.__qaPlaybackProbe = { audio, draws, setups };
        window.__qaThemeLifecycle = stage => {
          snapshot.state.packages = stage === 'removed' ? [] : [entry(themeReport, stage === 'selected')];
          snapshot.reports = stage === 'removed' ? {} : { [themeReport.digest]:themeReport };
          snapshot.state.desired = {
            schemaVersion:2, skin:stage === 'selected'
              ? {kind:'skin',packageId:themeReport.plugin.id,id:'harbor'} : null,
            effect:null, lyrics:null, enabled:{skin:true,effect:true,lyrics:true}, preset:null,
          };
          snapshotListener({payload:publish()});
        };
      }
      const themePath = '/tmp/harbor.nmplugin';
      window.__qaImportPath = themePath;
      const confirmedBatches = new Map();
      let successfulAudioReviews = 0;
      let tasks=[
        {id:'ready-task',title:'Compatible audio',quality,state:'paused',downloaded:12,total:100},
        {id:'stale-task',title:'Old locator',reason:scenario==='availability'?'INCOMPATIBLE':null,packageId:report.plugin.id,quality,state:'paused',downloaded:30,total:100},
        {id:'unselected-task',title:'Unselected audio',quality,state:'paused',downloaded:0,total:100,discardable:true},
        {id:'removed-task',title:'Former source',packageId:report.plugin.id,sourceId:'retired',compatibility:'missingSource',
          quality,state:'paused',reason:'SOURCE_UPDATING',downloaded:42,total:100},
        {id:'retry-task',title:'Retrying audio',quality,state:'preparing',reason:'MEDIA_RETRY_WAIT',downloaded:42,total:100},
        {id:'save-conflict',title:'Save conflict',packageId:'com.example.removed',quality,state:'attention',reason:'PUBLICATION_CONFLICT',downloaded:100,total:100},
      ];
      if (scenario === 'availability') tasks.push({
        id:'local', title:'Local publication', packageId:'com.example.removed', state:'paused',
        reason:'PUBLICATION_PENDING', quality, downloaded:100,total:100,
      });
      window.__qaRequests=requests;
      window.__qaLegacyInvokes=[];
      window.__qaExpireQuery = query => expiryListener({payload:query});
      window.__qaExpireStage = ticket => stageExpiryListener({payload:ticket});
      window.__qaFinishCleanup = () => { snapshot.runtime.stopping = []; };
      window.__qaAdvanceRepository = () => snapshotListener({payload:publish()});
      window.__qaDeferRecovery = () => {
        snapshot.runtime.updating = [report.plugin.id];
        snapshot.runtime.deferredRecovery = [report.plugin.id];
        const installed = snapshot.state.packages.find(pkg => pkg.id === report.plugin.id);
        installed.candidate = updateReport.digest;
        installed.versions.push(version(updateReport));
        snapshot.reports[updateReport.digest] = updateReport;
        snapshotListener({payload:publish()});
      };
      window.__qaHideCandidateReport = () => {
        delete snapshot.reports[updateReport.digest];
        window.__qaAdvanceRepository();
      };
      window.__qaRotateSourceAuthority = (packageId = report.plugin.id, replaceDigest = false) => {
        const installed = snapshot.state.packages.find(pkg => pkg.id === packageId);
        if (replaceDigest) {
          const digest = 'e'.repeat(64);
          snapshot.reports[digest] = { ...snapshot.reports[installed.current], digest };
          installed.versions.push(version(snapshot.reports[digest], true));
          installed.current = digest;
        } else {
          installed.sourceEpoch = snapshot.state.revision + 1;
        }
        window.__qaAdvanceRepository();
      };
      window.__qaInstallLyrics = () => {
        snapshot.reports[lyricsReport.digest] = lyricsReport;
        snapshot.state.packages.push(entry(lyricsReport,true));
        window.__qaAdvanceRepository();
      };
      window.__qaBackgroundSourceFault = () => {
        const installed = snapshot.state.packages.find(pkg => pkg.id === report.plugin.id);
        installed.sourceRetry = true;
        installed.lastError = 'Fixture source stopped after a handler error';
        snapshotListener({payload:publish()});
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}};
      window.__TAURI_INTERNALS__={
        metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
        transformCallback:callback=>{
          const id = callbacks.size + 1;
          callbacks.set(id,callback);
          return id;
        },
        convertFileSrc:path=>path === playbackPath || (scenario === 'host' && path?.startsWith('/qa-visual/')) ? location.origin + path : '',
        invoke: async (cmd,args) => {
          if (scenario === 'host' && Object.hasOwn(window.__qaVisualCommands, cmd)) return window.__qaVisualCommands[cmd](args);
          if (cmd === 'theme_repository') {
            const request=args.request;
            requests.push(request);
            if (scenario === "host") return window.__qaHostRead(request);
            switch(request.op) {
              case 'capabilities': return snapshot.runtime.pluginCapabilities;
              case 'sourceSnapshot': return readSnapshot();
              case 'snapshot':
                if (requests.filter(x=>x.op==='snapshot').length === 1) {
                  if (scenario.endsWith('failure')) throw {code:'STORAGE_FAILED',message:'Store inaccessible'};
                  if (scenario.endsWith('delay')) await new Promise(resolve=>{ window.__qaReleaseSnapshot = resolve; });
                }
                return readSnapshot();
              case 'safe':
                snapshot.state.safeMode = request.enabled;
                return publish();
              case 'inspectBundled':
                if (scenario === 'bundled-update' && !window.__qaFinishInspection) {
                  await new Promise(resolve => { window.__qaFinishInspection = resolve; });
                  throw {code:'REVISION_CONFLICT', message:'Stale import'};
                }
                if (request.digest !== report.digest) throw Error("Wrong bundled digest");
                return {ticket:`bundled-preview-${++bundledPreview}`,report};
              case 'inspect': {
                if (request.path === '/tmp/audio-repair.nmplugin') {
                  return {ticket:'repair-audio',report,repair:true};
                }
                const fixture = request.path === themePath ? themeReport : updateReport;
                return {ticket:fixture.digest,report:fixture,replacingCandidate:fixture === updateReport
                  ? {digest:'pending',version:'1.5.0'} : null};
              }
              case 'install': {
                if (window.__qaRejectInstall) {
                  window.__qaRejectInstall = false;
                  throw {code:'VERSION_CONFLICT',message:'Fixture version conflict'};
                }
                if (request.ticket === 'repair-audio') {
                  const installed = snapshot.state.packages.find(pkg => pkg.id === report.plugin.id);
                  installed.enabled = false;
                  installed.quarantined = false;
                  installed.sourceEpoch = snapshot.state.revision + 1;
                  return publish();
                }
                const fixture = request.ticket === `bundled-preview-${bundledPreview}` ? report
                  : [themeReport,updateReport].find(item => item.digest === request.ticket);
                const installed = snapshot.state.packages.find(pkg => pkg.id === fixture.plugin.id);
                snapshot.reports[fixture.digest] = fixture;
                if (installed) {
                  installed.candidate = fixture.digest;
                  installed.versions.push(version(fixture));
                } else {
                  snapshot.state.packages.push(entry(fixture,false));
                }
                return publish();
              }
              case 'toggle':
                snapshot.state.packages.find(pkg => pkg.id === request.id).enabled = request.enabled;
                if (!request.enabled && snapshot.runtime.deferredRecovery?.includes(request.id)) {
                  snapshot.runtime.deferredRecovery = [];
                  snapshot.runtime.updating = [];
                  return publish();
                }
                if (!request.enabled && request.id === report.plugin.id) {
                  snapshot.runtime.stopping = [request.id];
                  snapshotListener({payload:publish()});
                  await new Promise(resolve => { window.__qaTimeoutCleanup = resolve; });
                  snapshotListener({payload:readSnapshot()});
                  throw {code:'TIMEOUT',message:'Fixture download still stopping'};
                }
                return publish();
              case 'select':
                if (scenario !== 'archive' || request.revision !== snapshot.state.revision) throw Error("Unexpected selection");
                snapshot.state.desired = request.desired;
                return publish();
              case 'remove':
                snapshot.state.packages = snapshot.state.packages.filter(pkg => pkg.id !== request.id);
                return publish();
              case 'sourceEnable': {
                const installed = snapshot.state.packages.find(pkg => pkg.id === request.id);
                if (request.revision !== snapshot.state.revision) throw Error('Stale source approval');
                if (scenario === 'readiness') {
                  installed.sourceEpoch = snapshot.state.revision + 1;
                  const pending = publish();
                  snapshotListener({payload:pending});
                  await new Promise(resolve=>{ window.__qaFinishReadiness = resolve; });
                  return pending;
                }
                const active = installed.versions.find(v=>v.digest === installed.current);
                active.grants = request.domains;
                active.mediaGrants = request.mediaDelivery;
                installed.enabled = true;
                installed.sourceRetry = false;
                installed.sourceEpoch = snapshot.state.revision + 1;
                return publish();
              }
              case 'pluginSettings': {
                const installed = snapshot.state.packages.find(pkg => pkg.id === request.id);
                const current = installed.versions.find(version => version.digest === request.digest);
                if (window.__qaConflictSettings) {
                  window.__qaConflictSettings = false;
                  publish();
                  throw {code:'REVISION_CONFLICT',message:'Fixture settings revision changed'};
                }
                if (installed.enabled || request.revision !== snapshot.state.revision) throw Error('Stale settings request');
                current.settings = request.settings;
                installed.sourceEpoch = snapshot.state.revision + 1;
                return publish();
              }
              case 'pluginUpdateSettings': {
                if (scenario === 'bundled-update' && !window.__qaFinishPreview) {
                  await new Promise(resolve => { window.__qaFinishPreview = resolve; });
                }
                const theme = request.digest === 'theme-update';
                const current = {version:'1.0.0',author:'Original',hostApi:'2.0',networkMethods:theme ? [] : ['get']};
                const candidate = {version:theme?'2.0.0':'1.2.0',author:'New author',hostApi:'2.1',networkMethods:theme ? [] : ['get','redirect']};
                const before = {dataVersion:1,readableDataVersions:[],formats:['m4a']};
                const contributions = theme ? [{kind:'ui.theme',id:'harbor',before:{},after:null}] : [
                  {kind:'source.download',id:'bilibili',before,after:{dataVersion:2,readableDataVersions:[1],formats:['m4a','mp3']}},
                  {kind:'source.lyrics',id:'no-tasks',before:null,after:{...before,formats:[]}},
                  {kind:'source.download',id:'old-download',before,after:null},
                ];
                return {impact:{current,candidate,contributions},values:{compact:false,gain:3},conflicts:request.digest === 'theme-update' ? [] : ['gain'],removed:[],reviewId:'review-'+request.digest,
                  removedSkin:request.digest === 'theme-update' ? 'harbor' : null,
                  tasks:{active:1,resumable:1,reparse:1,missingSource:1,missingSourceIds:['retired']}};
              }
              case 'pluginDiscardUpdate': {
                const installed = snapshot.state.packages.find(pkg => pkg.id === request.id);
                if (request.revision !== snapshot.state.revision || installed.candidate !== request.digest) {
                  throw Error('Stale candidate removal');
                }
                installed.versions = installed.versions.filter(version => version.digest !== request.digest);
                installed.candidate = null;
                delete snapshot.reports[request.digest];
                return publish();
              }
              case 'pluginUpdate': {
                const installed = snapshot.state.packages.find(pkg => pkg.id === request.id);
                if (request.revision !== snapshot.state.revision) throw Error('Stale update approval');
                if (request.reviewId !== 'review-'+request.digest) throw Error('Missing impact review');
                if (window.__qaConcurrentEdit) {
                  window.__qaConcurrentEdit = false;
                  publish();
                  throw {code:'REVISION_CONFLICT',field:'revision',message:'Concurrent edit'};
                }
                if (window.__qaChangeTasks) {
                  window.__qaChangeTasks = false;
                  throw {code:'REVISION_CONFLICT',message:'Task impact changed'};
                }
                const upgraded = installed.versions.find(v=>v.digest === request.digest);
                upgraded.grants = request.domains;
                upgraded.mediaGrants = request.mediaDelivery;
                installed.previous = installed.current;
                installed.current = request.digest;
                installed.candidate = null;
                return publish();
              }
              case 'audioTasks': {
                const rows = tasks.map(task=>({
                  packageId:report.plugin.id,sourceId:'bilibili',sourceDigest:report.digest,
                  compatibility:task.reason === 'INCOMPATIBLE' ? 'reparse' : 'continue',...task,
                }));
                if (window.__qaHoldTaskPoll) {
                  window.__qaHoldTaskPoll = false;
                  return new Promise(resolve => { window.__qaReleasePoll = () => resolve(rows); });
                }
                return rows;
              }
              case 'audioPause':
                tasks = tasks.map(task => task.id === request.id ? {...task,state:'paused',reason:'USER_PAUSED'} : task);
                return null;
              case 'audioResolve': {
                const installed = snapshot.state.packages.find(pkg => pkg.id === request.package);
                if (installed?.lastError) {
                  installed.lastError = null;
                  publish();
                }
                return {items:[item],hasMore:false};
              }
              case 'audioRecover': return {items:[item],hasMore:false};
              case 'sourceSearch':
                if (window.__qaLyricsRequireSignIn) {
                  window.__qaLyricsRequireSignIn = false;
                  throw {code:'AUTH_REQUIRED',message:'插件来源要求登录'};
                }
                return [{id:'qa-lyric',title:'QA lyric',artist:'QA'}];
              case 'sourceFetch':
                if (window.__qaHoldLyricPreview) {
                  window.__qaHoldLyricPreview = false;
                  await new Promise(resolve => { window.__qaReleaseLyricPreview = resolve; });
                }
                return {previewId:'qa-preview',content:'[00:00.00]QA lyric line'};
              case 'sourceCancel':
              case 'sourceApply': return null;
              case 'audioCancel':
                if (window.__qaHoldAudioCancel) {
                  window.__qaHoldAudioCancel = false;
                  await new Promise(resolve => { window.__qaReleaseAudioCancel = resolve; });
                }
                return null;
              case 'audioDiscard':
                if (!request.keepFiles) {
                  tasks = tasks.map(task => task.id === request.id ? {...task,state:'attention',reason:'DISCARD_BLOCKED'} : task);
                  throw {code:'DISCARD_BLOCKED',message:'Fixture preserves a changed file'};
                }
                tasks = tasks.filter(task => task.id !== request.id);
                return null;
              case 'audioContinueBatch':
                tasks = tasks.map(task => task.id === 'ready-task' ? {...task,state:'queued'}
                  : task.id === 'stale-task' ? {...task,reason:'INCOMPATIBLE'} : task);
                return [{id:'ready-task',accepted:true},{id:'stale-task',accepted:false,
                  error:{code:'INCOMPATIBLE',message:'Fixture requires a new locator'}}];
              case 'audioContinue':
                if (request.id === 'save-conflict') {
                  if (!window.__qaClearSaveConflict) throw {code:'PUBLICATION_CONFLICT',message:'Fixture destination still occupied'};
                  tasks = tasks.map(task => task.id === request.id ? {...task,state:'completed',reason:undefined,savedPath:'/tmp/isolated-downloads/recovered.m4a'} : task);
                }
                return null;
              case 'audioPropose':
                if (window.__qaUnsupportedDownloadVolume) {
                  window.__qaUnsupportedDownloadVolume = false;
                  throw {code:'UNSUPPORTED_DOWNLOAD_VOLUME',message:'Fixture disk format unsupported'};
                }
                return {proof:'qa-host-proof-'+ ++successfulAudioReviews,directory:'/tmp/isolated-downloads',items:[{...item,quality}]};
              case 'audioDismissReview': return null;
              case 'audioConfirm': {
                const recorded = confirmedBatches.get(request.operationId);
                if (recorded) return recorded;
                if (window.__qaRejectConfirm) {
                  const code = window.__qaRejectConfirm;
                  window.__qaRejectConfirm = null;
                  throw {code,message:'Fixture rejected download review'};
                }
                const ids = ['qa-task'];
                confirmedBatches.set(request.operationId, ids);
                tasks=[...tasks,{id:ids[0],title:item.title,quality,state:'completed',downloaded:100,total:100,savedPath:'/tmp/isolated-downloads/qa.m4a'}];
                if (window.__qaLoseConfirmReply) {
                  window.__qaLoseConfirmReply = false;
                  throw Error('Fixture lost download receipt');
                }
                return ids;
              }
              case 'audioImport':
                if (window.__qaLoseImportReply) {
                  window.__qaLoseImportReply = false;
                  throw Error('Fixture lost library import receipt');
                }
                return '/tmp/isolated-downloads/qa.m4a';
              case 'interfaceImage':
                if (request.id !== themeReport.plugin.id) return null;
                if (!request.themeId && window.__qaFailNextIcon) {
                  window.__qaFailNextIcon = false;
                  throw {code:'RUNTIME_FAILED',message:'Fixture icon read failed'};
                }
                if (request.themeId && window.__qaHoldThemeImage) {
                  window.__qaHoldThemeImage = false;
                  await new Promise(resolve => { window.__qaReleaseThemeImage = resolve; });
                  window.__qaThemeImageResponseSent = true;
                }
                return iconUrl;
            }
            return null;
          }
          if (cmd.includes('bilibili')) window.__qaLegacyInvokes.push({cmd,args});
          if (cmd === 'plugin:dialog|open') return window.__qaImportPath;
          if (cmd === 'plugin:event|listen' && args.event === 'plugin-update-state') {
            snapshotListener = callbacks.get(args.handler);
          }
          if (cmd === 'plugin:event|listen' && args.event === 'plugin-query-expired') {
            expiryListener = callbacks.get(args.handler);
          }
          if (cmd === 'plugin:event|listen' && args.event === 'plugin-stage-expired') {
            stageExpiryListener = callbacks.get(args.handler);
          }
          if (cmd === 'macos_visual_system_state') return {visible:true,reduceMotion:false,lowPower:false,scaleFactor:1};
          if (cmd === 'desktop_platform') return {platform,version:platform,isWindows,traySupported:false};
          if (cmd.startsWith('plugin:event|')) return 1;
          if (cmd === 'plugin:app|version') return '0.1.0';
          if (cmd === 'is_media_track_accessible') return args.path === playbackPath;
          if (cmd === 'list_library' && enabled === true) return [{
            path:playbackPath,title:'QA renderer continuity',artist:'QA',favorite:false,playCount:0,
            progressMs:0,durationMs:scenario === 'host' ? 120000 : 25000,mediaKind:'audio',available:true,
          }];
          if (cmd.startsWith('list_') || cmd.includes('recommendation') || cmd==='macos_take_external_open_paths') return [];
          return null;
        },
      };
    },{enabled,scenario,report,lyricsReport,themeReport,updateReport,iconUrl,platform,isWindows,playbackPath});
    if (isWindows && enabled === true) {
      await page.goto(origin + '/qa-preferences');
      await page.evaluate(() => new Promise((resolve,reject) => {
        const open = indexedDB.open('nanomusic',1);
        open.onupgradeneeded = () => open.result.createObjectStore('preferences');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('preferences','readwrite');
          tx.objectStore('preferences').put('en','language');
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      }));
    }
    if (scenario === "host") {
      const { verifyHostPlayback } = await import('./host-playback-regression.mjs');
      await verifyHostPlayback(page, origin, repository, option('--sdk'), startHostPlayback, continuity, BUILT_IN_THEMES);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({platform, engine, scenario, result:"pass", actualProductionFrontend:true,
        nativeRepository:true, simulatedDesktopIPC:true}));
      await context.close();
      continue;
    }
    await page.goto(origin);
    await page.waitForFunction(()=>window.__qaRequests.some(x=>x.op==='snapshot'));
    if (isWindows && enabled === true) {
      await page.getByRole('button',{name:/^(设置|Settings)$/}).click();
      await page.locator('.settings-page [data-settings-section="library"]').waitFor();
      assert.equal(await page.locator('[data-settings-section="scene"]').count(),0);
    }
    try {
      await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click({timeout:5000});
    } catch (error) {
      console.log(JSON.stringify({text: (await page.locator('body').innerText()).slice(0,3000), errors}));
      throw error;
    }
    if (scenario.endsWith("delay")) {
      if (enabled === true) {
        await page.getByRole('button',{name:/旧版 Bilibili 记录|Legacy Bilibili history/}).click();
        await page.getByRole('heading',{name:/旧版 Bilibili 记录|Legacy Bilibili history/}).waitFor();
        assert.equal(await page.locator('.downloader-resolve input').count(),0);
        await page.getByRole('button',{name:/插件音频下载|Plugin audio downloads/}).click();
        assert.equal(await page.locator('.plugin-audio-page').count(),0);
      } else {
        await page.locator('.downloader-resolve input').waitFor();
      }
      await page.evaluate(()=>window.__qaReleaseSnapshot());
      if (enabled === true) await page.locator('.plugin-audio-page').waitFor();
    } else if (scenario.endsWith("failure")) {
      if (enabled === true) {
        await page.getByText(/下载服务暂不可用|Download services are unavailable/).waitFor();
        assert.equal(await page.locator('.downloader-resolve input').count(),0);
        const history = /旧版 Bilibili 记录|Legacy Bilibili history/;
        await page.getByRole('button',{name:history}).click();
        await page.getByRole('heading',{name:history}).waitFor();
        await page.getByRole('button',{name:/插件音频下载|Plugin audio downloads/}).click();
        await page.getByRole('button',{name:/^(重试|Retry)$/}).click();
        await page.locator('.plugin-audio-page').waitFor();
        assert.deepEqual(await page.evaluate(()=>window.__qaLegacyInvokes),[]);
      } else {
        await page.locator('.downloader-resolve input').waitFor();
        await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
        await page.getByRole('button',{name:/重新加载插件仓库|Retry loading extensions/}).click();
        await page.getByText('Store inaccessible').waitFor({state:'detached'});
        await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click();
        await page.locator('.downloader-resolve input').waitFor();
      }
      assert.equal(await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='snapshot').length),2);
    } else if (scenario === "archive") {
      await page.getByRole("button",{name:/^(插件管理|Plugin Manager)$/}).click();
      await page.getByRole("combobox",{name:/按状态筛选|Filter by status/}).selectOption("archived");
      const card = page.locator(".plugin-archive");
      await card.waitFor({timeout:5000});
      assert.match(await card.innerText(), /格式 1|Format 1/);
      assert.match(await card.innerText(), /格式 2|Format 2/);
      assert.equal(await card.locator("button").count(),1);
      assert.equal(await page.locator(".plugin-slots,.plugin-presets,.theme-version,.plugin-row-update").count(),0);
      const remove = card.getByRole("button",{name:/卸载扩展|Uninstall extension/});
      assert.ok(await remove.isDisabled());
      await page.getByRole("button",{name:/清除旧特效选择|Clear old effect/}).click();
      await page.waitForFunction(()=>window.__qaRequests.some(x=>x.op==="select"));
      await card.getByRole("checkbox").check();
      await remove.click();
      await card.waitFor({state:"detached"});
      const requests = await page.evaluate(()=>window.__qaRequests);
      const {desired} = requests.find(x=>x.op==="select");
      assert.equal(desired.skin.id,"harbor");
      assert.equal(desired.effect,null);
      assert.equal(desired.enabled.effect,false);
      assert.equal(requests.find(x=>x.op==="remove").id,"dev.old");
      assert.ok(!requests.some(x=>["activate","configure","preset","toggle","openPlayback"].includes(x.op)));
    } else if (scenario === "bundled-update") {
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      const review = page.getByRole('button',{name:/审核随附更新|Review bundled update/});
      const enter = page.getByRole('button',{name:/进入安全模式|Enter safe mode/});
      const leave = page.getByRole('button',{name:/退出安全模式|Leave safe mode/});
      await review.click();
      await page.waitForFunction(() => Boolean(window.__qaFinishInspection));
      assert.equal(await review.isEnabled(), false);
      await enter.click();
      await leave.waitFor();
      await page.evaluate(() => window.__qaFinishInspection());
      await page.getByText(/Stale import/).waitFor();
      await leave.click();
      await review.click();
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='install')),false);
      await page.getByRole('button',{name:/暂存更新|Stage update/}).click();
      await review.waitFor({state:'detached'});
      await page.getByRole('combobox',{name:/按状态筛选|Filter by status/}).selectOption('disabled');
      const preview = page.getByRole('button',{name:/预览升级影响|Preview update impact/});
      await preview.click();
      await page.waitForFunction(() => Boolean(window.__qaFinishPreview));
      assert.equal(await preview.isEnabled(), false);
      await enter.click();
      await leave.waitFor();
      await page.evaluate(() => window.__qaFinishPreview());
      await leave.click();
      await preview.click();
      await page.locator('.plugin-update-impact').waitFor();
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='pluginUpdate')),false);
    } else if (scenario === "availability") {
      const view = page.locator('.plugin-audio-page');
      const ready = view.locator('.plugin-audio-row').filter({hasText:'Compatible audio'});
      const stale = view.locator('.plugin-audio-row').filter({hasText:'Old locator'});
      await ready.getByRole('checkbox').check();
      await stale.getByRole('button',{name:/^(重新解析|Resolve again)$/}).click();
      await view.getByRole('button',{name:/退出重新解析|Exit recovery/}).waitFor();
      await page.evaluate(()=>window.__qaSetEnabled(false));
      await view.getByRole('button',{name:/退出重新解析|Exit recovery/}).waitFor({state:'detached'});
      for (const row of [ready,stale]) {
        await row.getByText(/来源已停用|Source disabled/).waitFor();
        assert.equal(await row.getByRole('checkbox').count(),0);
        assert.equal(await row.getByRole('button',{name:/^(继续|Continue|重新解析|Resolve again)$/}).count(),0);
        await row.getByRole('button',{name:/管理来源|Manage source/}).waitFor();
      }
      await view.getByRole('button',{name:/重试保存|Retry saving/}).waitFor();
      const local = view.locator('.plugin-audio-row').filter({hasText:'Local publication'});
      assert.equal(await local.getByRole('button',{name:/继续保存|Resume saving/}).isEnabled(),true);
      assert.equal(await local.getByRole('checkbox').isEnabled(),true);
      await view.getByRole('button',{name:/移除暂停任务|Remove paused task/}).waitFor();
      await page.evaluate(()=>window.__qaSetEnabled(true));
      await ready.getByRole('checkbox').waitFor();
      assert.equal(await ready.getByRole('checkbox').isChecked(),false);
      await stale.getByRole('button',{name:/^(重新解析|Resolve again)$/}).waitFor();
    } else if (scenario === "readiness") {
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      const details = page.getByRole('region',{name:/^(插件详情|Extension details)$/});
      await page.locator('.plugin-package-row').filter({hasText:/哔哩哔哩音频|Bilibili Audio/}).click();
      await details.getByRole('checkbox',{name:/批准上述解析域名和媒体传输范围|Approve the listed lookup domains and media scopes/}).check();
      await details.getByRole('button',{name:/^(启用|Enable)$/}).click();
      await page.waitForFunction(()=>typeof window.__qaFinishReadiness==='function');
      await page.locator('.plugin-package-row').filter({hasText:/LRCLIB/i}).click();
      await details.getByRole('button',{name:/^(停用|Disable)$/}).click();
      await page.waitForFunction(id=>window.__qaRequests.some(x=>x.op==='toggle' && x.id===id && !x.enabled),lyricsReport.plugin.id);
      await page.getByRole('button',{name:/进入安全模式|Enter safe mode/}).click();
      const leave = page.getByRole('button',{name:/退出安全模式|Leave safe mode/});
      await leave.waitFor();
      await page.evaluate(()=>window.__qaFinishReadiness());
      await page.waitForFunction(()=>window.__qaRequests.some(x=>x.op==='safe' && x.enabled));
      assert.equal(await leave.isVisible(),true);
    } else if (enabled === "unknown") {
      await page.getByText(/下载服务暂不可用|Download services are unavailable/).waitFor();
      assert.equal(await page.locator('.downloader-page input').count(),0);
      assert.deepEqual(await page.evaluate(()=>window.__qaLegacyInvokes),[]);
    } else if (enabled === "updates-only") {
      await page.locator('.downloader-resolve input').waitFor();
      assert.equal(await page.locator('.plugin-audio-page').count(),0);
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      const details = page.getByRole('region',{name:/^(插件详情|Extension details)$/});
      assert.equal(await details.getByRole('button',{name:/应用更新|Apply update/}).isDisabled(),true);
      await details.getByRole('button',{name:/预览升级影响|Preview update impact/}).click();
      await details.getByText(/回退到内置界面|built-in interface/).waitFor();
      await details.getByRole('button',{name:/应用更新|Apply update/}).click();
      await page.locator('.plugin-package-row').filter({hasText:'v2.0.0'}).waitFor();
      assert.equal(await page.evaluate(()=>window.__qaRequests.find(x=>x.op==='pluginUpdate').digest),'theme-update');
      await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click();
      await page.locator('.downloader-resolve input').waitFor();
    } else if (!enabled) {
      await page.getByRole('heading',{name:/Bilibili/}).waitFor({timeout:8000});
      await page.locator('.downloader-resolve input').waitFor();
      assert.equal(await page.locator('.plugin-audio-page').count(),0);
      await page.getByRole('button',{name:/^(设置|Settings)$/}).click();
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      const manager = page.getByRole('region',{name:/^(插件管理|Plugin Manager)$/});
      await manager.getByText(/当前版本无法运行此扩展的来源功能|This build cannot run this extension/).waitFor();
      assert.equal(await manager.getByRole('button',{name:/^(启用|Enable)$/}).isDisabled(),true);
      assert.equal(await manager.locator('.plugin-network-approval').count(),0);
      await page.evaluate(() => window.__qaDeferRecovery());
      await manager.getByText(/旧版本的恢复记录已保留|Recovery is saved/).waitFor();
      assert.equal(await manager.getByRole('button',{name:/刷新维护状态|Refresh maintenance status/}).count(),0);
      await manager.getByRole('button',{name:/放弃恢复并保持停用|Skip recovery and keep disabled/}).click();
      await manager.getByText(/当前版本无法应用扩展更新|This build cannot apply extension updates/).waitFor();
      assert.equal(await manager.getByRole('button',{name:/应用更新|Apply update/}).isDisabled(),true);
      await manager.getByText(/扩展包详情|Package details/).click();
      await manager.getByRole('button',{name:/卸载扩展|Uninstall extension/}).click();
      await manager.getByText(/还没有安装扩展|No extensions installed/).waitFor();
    } else {
      const view=page.locator('.plugin-audio-page');
      await view.waitFor({timeout:8000});
      const retrying = view.locator('.plugin-audio-row').filter({hasText:'Retrying audio'});
      await retrying.getByText(/等待自动重试|Waiting to retry/).waitFor();
      // A stale list read must neither block the pause receipt nor undo it.
      await page.evaluate(() => { window.__qaHoldTaskPoll = true; });
      await page.waitForFunction(() => typeof window.__qaReleasePoll === 'function');
      await retrying.getByRole('button',{name:/^暂停$|^Pause$/}).click();
      await retrying.getByText(/手动暂停|Paused by user/).waitFor({ timeout: 4000 });
      await page.evaluate(async () => {
        window.__qaReleasePoll();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await retrying.getByRole('button',{name:/^暂停$|^Pause$/}).count(), 0);
      assert.match(await retrying.innerText(), /手动暂停|Paused by user/);
      await retrying.getByText(/来源已卸载|Source uninstalled/).waitFor();
      assert.equal(await retrying.getByRole('button',{name:/^继续$|^Continue$/}).count(),0);
      assert.match(await retrying.innerText(),/42%/);
      assert.equal(await view.locator('select').count(),0);
      await view.getByRole('button',{name:/打开插件管理|Open Plugin Manager/}).click();
      const installBundled = page.getByRole('button',{name:/安装随附的哔哩哔哩音频|Install bundled Bilibili Audio/});
      const confirmBundled = page.getByRole('button',{name:/^确认安装$|^Confirm install$/});
      await installBundled.click();
      await confirmBundled.waitFor();
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='install')),false);
      await page.getByRole('button',{name:/^取消$|^Cancel$/}).click();
      await installBundled.click();
      await confirmBundled.waitFor();
      await page.evaluate(()=>window.__qaExpireStage('bundled-preview-1'));
      assert.equal(await confirmBundled.isVisible(),true);
      await page.evaluate(()=>window.__qaExpireStage('bundled-preview-2'));
      await confirmBundled.waitFor({state:'detached'});
      await page.getByText(/导入预览已过期|The import preview expired/).waitFor();
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='install')),false);
      await installBundled.click();
      await page.evaluate(()=>{window.__qaRejectInstall = true;});
      await confirmBundled.click();
      await confirmBundled.waitFor({state:'detached'});
      await page.getByText('Fixture version conflict').waitFor();
      await page.getByText(/提升版本号再导入|bump the version/).waitFor();
      await installBundled.click();
      await confirmBundled.click();
      await installBundled.waitFor({state:'detached'});
      await page.getByText(/^(来源设置|Source settings)$/).click();
      const gain = page.getByRole('spinbutton',{name:'Gain'});
      const saveSettings = page.getByRole('button',{name:/^(保存设置|Save settings)$/});
      for (const invalid of ['', '9']) {
        await gain.fill(invalid);
        await saveSettings.click();
        assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='pluginSettings')),false);
      }
      await gain.fill('4');
      await page.evaluate(()=>{window.__qaConflictSettings = true;});
      await saveSettings.click();
      await page.getByText('Fixture settings revision changed').waitFor();
      assert.equal(await gain.inputValue(),'4');
      await saveSettings.click();
      await page.waitForFunction(()=>window.__qaRequests.filter(request=>request.op==='pluginSettings').length===2);
      const writes = await page.evaluate(()=>window.__qaRequests.filter(request=>request.op==='pluginSettings'));
      assert.ok(writes[1].revision > writes[0].revision);
      assert.equal(writes[1].settings.gain,4);
      await gain.fill('5');
      const enableBundled = page.getByRole('button',{name:/^启用$|^Enable$/});
      assert.equal(await enableBundled.isDisabled(),true);
      const sourceApproval = page.getByRole('checkbox',{name:/批准上述解析域名和媒体传输范围|Approve the listed lookup domains and media scopes/});
      await sourceApproval.check();
      assert.equal(await enableBundled.isEnabled(),true);
      await page.evaluate(()=>window.__qaRotateSourceAuthority());
      await page.waitForFunction(()=>document.querySelector('.plugin-permissions .plugin-network-approval input')?.checked === false);
      assert.equal(await enableBundled.isDisabled(),true);
      await sourceApproval.check();
      await enableBundled.click();
      await page.getByRole('button',{name:/^停用$|^Disable$/}).waitFor();
      assert.equal(await gain.isDisabled(),true);
      assert.equal(await gain.inputValue(),'4');
      await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click();
      await view.locator('select').first().selectOption(report.plugin.id+'/bilibili');
      await view.getByRole('textbox').fill('BV1GJ411x7h7');
      await view.getByRole('button',{name:/^(解析|Resolve)$/}).click();
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).waitFor();
      await page.evaluate(()=>{ window.__qaHoldAudioCancel = true; });
      await view.getByRole('textbox').fill('https://www.bilibili.com/video/BV1GJ411x7h7');
      await page.waitForFunction(()=>typeof window.__qaReleaseAudioCancel === 'function');
      await view.getByRole('button',{name:/^(解析|Resolve)$/}).click();
      assert.equal(await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='audioResolve').length),1);
      await page.evaluate(()=>window.__qaReleaseAudioCancel());
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).check();
      const queries = await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='audioResolve'));
      assert.equal(queries.length,2);
      assert.notEqual(queries[0].query,queries[1].query);
      const chooseDirectory = view.getByRole('button',{name:/选择目录并审核|Choose folder and review/});
      const mediaChoice = view.getByRole('checkbox',{name:/Bilibili QA media/});
      await page.evaluate(()=>{ window.__qaUnsupportedDownloadVolume = true; });
      await chooseDirectory.click();
      await view.getByText(/此磁盘格式不支持安全保存音频|This disk format cannot safely save the audio/).waitFor();
      assert.equal(await mediaChoice.isChecked(),true);
      assert.equal(await view.getByRole('button',{name:/确认并开始|Confirm and start/}).count(),0);
      await chooseDirectory.click();
      const editBatch = view.getByRole('button',{name:/返回修改|Back to edit/});
      await editBatch.waitFor();
      assert.equal(await mediaChoice.isDisabled(),true);
      assert.equal(await chooseDirectory.isDisabled(),true);
      await editBatch.click();
      await editBatch.waitFor({state:'detached'});
      await mediaChoice.uncheck();
      await mediaChoice.check();
      await chooseDirectory.click();
      const startBatch = view.getByRole('button',{name:/确认并开始|Confirm and start/});
      for (const [code, notice] of [
        ['REVIEW_EXPIRED', /下载审核已失效|The download review expired/],
        ['RESTART_REQUIRED', /下载目录已变更|The download folder changed/],
      ]) {
        await page.evaluate(code => { window.__qaRejectConfirm = code; }, code);
        await startBatch.click();
        await view.getByText(notice).waitFor();
        assert.equal(await startBatch.count(),0);
        assert.equal(await mediaChoice.isChecked(),true);
        await chooseDirectory.click();
      }
      await page.evaluate(() => { window.__qaLoseConfirmReply = true; });
      await startBatch.click();
      await view.getByText(/未收到下载确认回执|The download receipt was not received/).waitFor();
      await startBatch.click();
      await page.evaluate(()=> { window.__qaLoseImportReply = true; });
      await view.getByRole('button',{name:/加入音乐库|Add to library/}).click({timeout:8000});
      await view.getByText(/未收到入库回执|The library import receipt was not received/).waitFor();
      await view.getByRole('button',{name:/加入音乐库|Add to library/}).click({timeout:8000});
      await view.getByRole('button',{name:/已入库|Imported/}).waitFor({timeout:8000});
      const requests=await page.evaluate(()=>window.__qaRequests);
      assert.deepEqual(requests.find(x=>x.op==='audioPropose').selections,[{itemId:'opaque-host-item',qualityId:'aac-30280'}]);
      assert.equal(requests.find(x=>x.op==='audioDismissReview').proof,'qa-host-proof-1');
      const confirmations = requests.filter(x=>x.op==='audioConfirm');
      assert.deepEqual(confirmations.map(x=>x.proof),['qa-host-proof-2','qa-host-proof-3','qa-host-proof-4','qa-host-proof-4']);
      assert.equal(new Set(confirmations.map(x=>x.operationId)).size,3);
      assert.equal(confirmations[2].operationId,confirmations[3].operationId);
      assert.equal(requests.filter(x=>x.op==='audioResolve').length,2);
      const imports = requests.filter(x=>x.op==='audioImport');
      assert.equal(imports.length,2);
      assert.equal(imports[0].id,'qa-task');
      assert.deepEqual(imports[0],imports[1]);
      const retired = view.locator('.plugin-audio-row').filter({hasText:'Former source'});
      await retired.getByText(/当前版本已移除原来源|Source removed in this version/).waitFor();
      assert.equal(await retired.getByRole('button',{name:/^(继续|Continue|重新解析|Resolve again)$/}).count(),0);
      assert.equal(await retired.getByRole('checkbox').count(),0);
      const conflict = view.locator('.plugin-audio-row').filter({hasText:'Save conflict'});
      const retrySave = conflict.getByRole('button',{name:/重试保存|Retry saving/});
      assert.equal(await conflict.getByText(/来源已卸载|Source uninstalled/).count(),0);
      await conflict.getByRole('button',{name:/只移除记录|Remove record only/}).click();
      await view.getByText(/现有文件留在下载目录|keep files in the download folder/).waitFor();
      await view.getByRole('button',{name:/取消移除|Cancel removal/}).click();
      await retrySave.click();
      await view.getByText('Fixture destination still occupied').waitFor();
      await page.evaluate(()=> { window.__qaClearSaveConflict = true; });
      await retrySave.click();
      await conflict.getByRole('button',{name:/加入音乐库|Add to library/}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='audioContinue' && x.id==='save-conflict')),
        [{op:'audioContinue',id:'save-conflict'},{op:'audioContinue',id:'save-conflict'}]);
      await view.getByRole('checkbox',{name:/Compatible audio/}).check();
      await view.getByRole('checkbox',{name:/Old locator/}).check();
      await view.getByRole('button',{name:/继续选中任务|Continue selected tasks/}).click();
      await view.getByText(/Fixture requires a new locator/).waitFor();
      const batch = await page.evaluate(()=>window.__qaRequests.find(x=>x.op==='audioContinueBatch'));
      assert.deepEqual(batch.ids,['ready-task','stale-task']);
      await view.getByRole('button',{name:/^(重新解析|Resolve again)$/}).click();
      await view.getByRole('textbox').fill('BV1GJ411x7h7');
      await view.getByRole('button',{name:/^(解析|Resolve)$/}).click();
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).waitFor();
      const recovery = await page.evaluate(()=>window.__qaRequests.find(x=>x.op==='audioRecover'));
      assert.equal(recovery.id,'stale-task');
      assert.equal(recovery.input,'BV1GJ411x7h7');
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).check();
      await view.getByRole('button',{name:/选择目录并审核|Choose folder and review/}).click();
      const confirm = view.getByRole('button',{name:/确认并开始|Confirm and start/});
      await confirm.waitFor();
      await page.evaluate(query=>window.__qaExpireQuery(query),queries[0].query);
      assert.equal(await confirm.isVisible(),true);
      await page.evaluate(query=>window.__qaExpireQuery(query),recovery.query);
      await view.getByText(/解析结果已过期|These results have expired/).waitFor();
      assert.equal(await confirm.count(),0);
      assert.equal(await view.getByRole('checkbox',{name:/Bilibili QA media/}).count(),0);
      await view.getByRole('button',{name:/^(解析|Resolve)$/}).click();
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).check();
      await view.getByRole('button',{name:/选择目录并审核|Choose folder and review/}).click();
      await confirm.waitFor();
      await page.evaluate(()=>window.__qaRotateSourceAuthority());
      await view.getByText(/音频来源已变更|The source changed/).waitFor();
      assert.equal(await confirm.count(),0);
      assert.equal(await view.getByRole('checkbox',{name:/Bilibili QA media/}).count(),0);
      await view.getByRole('button',{name:/已入库|Imported/}).waitFor();
      await view.getByRole('button',{name:/移除暂停任务|Remove paused task/}).click();
      await view.getByRole('button',{name:/取消移除|Cancel removal/}).click();
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(x=>x.op==='audioDiscard')),false);
      await view.getByRole('button',{name:/移除暂停任务|Remove paused task/}).click();
      await view.getByRole('button',{name:/^(确认移除|Remove task)$/}).click();
      await view.getByText(/Fixture preserves a changed file/).waitFor();
      await view.getByRole('button',{name:/只移除记录|Remove record only/}).click();
      await view.getByRole('button',{name:/^(确认移除|Remove task)$/}).click();
      await view.getByText('Unselected audio',{exact:true}).waitFor({state:'detached'});
      const discards = await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='audioDiscard'));
      assert.deepEqual(discards,[
        {op:'audioDiscard',id:'unselected-task',keepFiles:false},
        {op:'audioDiscard',id:'unselected-task',keepFiles:true},
      ]);
      await page.evaluate(() => new Promise((resolve,reject) => {
        const open = indexedDB.open('nanomusic',1);
        open.onupgradeneeded = () => open.result.createObjectStore('preferences');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('preferences','readwrite');
          tx.objectStore('preferences').put([{id:'archive',title:'Archived audio',artist:'QA',
            quality:'192k',format:'m4a',savedPath:'/tmp/archived-audio.m4a',completedAtMs:1}], 'bilibiliDownloadHistory');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      }));
      await page.getByRole('button',{name:/旧版 Bilibili 记录|Legacy Bilibili history/}).click();
      await page.getByRole('heading',{name:/旧版 Bilibili 记录|Legacy Bilibili history/}).waitFor();
      await page.getByText('Archived audio',{exact:true}).waitFor();
      assert.equal(await page.locator('.downloader-page input, .downloader-page select').count(),0);
      assert.equal(await page.getByRole('button',{name:/清空历史|Clear History/}).count(),0);
      await page.getByRole('button',{name:/打开位置|Show in Folder/}).click();
      assert.deepEqual(await page.evaluate(()=>window.__qaLegacyInvokes),[
        {cmd:'reveal_bilibili_download',args:{path:'/tmp/archived-audio.m4a'}},
      ]);
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      const manager = page.getByRole('region',{name:/^(插件管理|Plugin Manager)$/});
      const list = manager.getByRole('navigation',{name:/已安装插件列表|Installed extension list/});
      const details = manager.getByRole('region',{name:/插件详情|Extension details/});
      const audio = list.getByRole('button',{name:/哔哩哔哩音频|Bilibili Audio/});
      const theme = list.getByRole('button',{name:/港湾|Harbor/});
      const importPackage = manager.getByRole('button',{name:/导入扩展包|Import package/});
      const audioHeading = details.getByRole('heading',{name:/哔哩哔哩音频|Bilibili Audio/});
      const themeHeading = details.getByRole('heading',{name:/港湾|Harbor/});
      await audioHeading.waitFor();
      await details.getByText('api.bilibili.com, b23.tv, www.bilibili.com',{exact:true}).waitFor();
      assert.equal(await manager.getByRole('button',{name:/导入扩展目录|Import folder/}).count(),0);
      await importPackage.click();
      await manager.getByRole('button',{name:/确认本地导入|Confirm local import/}).click();
      await themeHeading.waitFor();
      const iconReads = () => page.evaluate(id => window.__qaRequests.filter(
        request => request.op === 'interfaceImage' && request.id === id && !request.themeId,
      ).length, themeReport.plugin.id);
      const listIcon = theme.locator('img');
      const detailsIcon = details.locator('.plugin-card-icon img');
      const sharedIcon = await listIcon.evaluate(async image => {
        await image.decode();
        return image.naturalWidth > 0 ? image.src : '';
      });
      assert.match(sharedIcon,/^blob:/);
      assert.equal(await detailsIcon.getAttribute('src'),sharedIcon);
      assert.equal(await iconReads(),1);
      await audio.click();
      await audioHeading.waitFor();
      assert.ok(await page.evaluate(url => window.__qaInterfaceImages.live.has(url), sharedIcon));
      await theme.click();
      await themeHeading.waitFor();
      assert.equal(await detailsIcon.getAttribute('src'),sharedIcon);
      assert.equal(await iconReads(),1);
      assert.equal(await theme.getAttribute('aria-current'),'true');
      assert.equal(await details.locator('article').count(),1);
      assert.equal(await audioHeading.count(),0);
      assert.ok((await details.boundingBox()).x > (await list.boundingBox()).x);
      await page.setViewportSize({width:560,height:820});
      assert.ok((await details.boundingBox()).y > (await list.boundingBox()).y);
      await page.setViewportSize({width:1280,height:820});
      const search = manager.getByRole('searchbox',{name:/搜索插件|Search extensions/});
      await search.fill('COM.EXAMPLE.HARBOR');
      assert.equal(await list.getByRole('button').count(),1);
      await search.fill('NanoMusic Examples');
      assert.equal(await list.getByRole('button').count(),2);
      await manager.getByRole('combobox',{name:/按能力筛选|Filter by capability/}).selectOption('audio');
      await audioHeading.waitFor();
      await page.waitForFunction(() => window.__qaInterfaceImages.live.size === 0);
      await manager.getByRole('combobox',{name:/按状态筛选|Filter by status/}).selectOption('disabled');
      await details.getByText(/没有符合筛选条件的插件|No matching extensions/).waitFor();
      await page.evaluate(() => { window.__qaFailNextIcon = true; });
      await details.getByRole('button',{name:/清除筛选|Clear filters/}).click();
      await themeHeading.waitFor();
      await page.waitForFunction(() => !window.__qaFailNextIcon);
      assert.equal(await iconReads(),2);
      assert.equal(await listIcon.count(),0);
      assert.equal(await detailsIcon.count(),0);
      await audio.click();
      await audioHeading.waitFor();
      await theme.click();
      await themeHeading.waitFor();
      const retriedIcon = await listIcon.getAttribute('src');
      assert.match(retriedIcon,/^blob:/);
      assert.equal(await detailsIcon.getAttribute('src'),retriedIcon);
      assert.equal(await iconReads(),3);
      await details.getByRole('button',{name:/^(启用|Enable)$/}).click();
      const disable = details.getByRole('button',{name:/^(停用|Disable)$/});
      await disable.waitFor();
      await details.getByText(/^(扩展包详情|Package details)$/).click();
      const uninstall = details.getByRole('button',{name:/卸载扩展|Uninstall extension/});
      assert.equal(await uninstall.isDisabled(),true);
      await disable.click();
      await uninstall.click();
      await theme.waitFor({state:'detached'});
      await page.waitForFunction(() => window.__qaInterfaceImages.live.size === 0);
      await audioHeading.waitFor();
      assert.equal(await audio.getAttribute('aria-current'),'true');
      await page.evaluate(()=>{ window.__qaImportPath = '/tmp/audio-repair.nmplugin'; });
      await importPackage.click();
      await manager.getByText(/修复会恢复同一版本|Repair restores this exact version/).waitFor();
      await manager.getByRole('button',{name:/确认修复|Confirm repair/}).click();
      await audio.getByText(/已停用|Disabled/).waitFor();
      const repairEnable = details.getByRole('button',{name:/^(启用|Enable)$/});
      assert.equal(await repairEnable.isDisabled(),true);
      await details.getByRole('checkbox',{name:/批准上述解析域名和媒体传输范围|Approve the listed lookup domains and media scopes/}).check();
      await repairEnable.click();
      await audio.getByText(/已启用|Enabled/).waitFor();
      await page.evaluate(()=>{ window.__qaImportPath = '/tmp/audio-update.nmplugin'; });
      await importPackage.click();
      await manager.getByText(/将替换待审核的 v1.5.0|Replaces pending v1.5.0/).waitFor();
      await manager.getByRole('button',{name:/暂存更新|Stage update/}).click();
      await audio.getByLabel(/有待审核更新|Update to review/).waitFor();
      const apply = details.getByRole('button',{name:/应用更新|Apply update/});
      await page.evaluate(()=>window.__qaHideCandidateReport());
      const unavailable = details.getByText(/无法读取候选版本|The candidate could not be read/);
      await unavailable.waitFor();
      assert.equal(await apply.count(),0);
      await details.getByRole('button',{name:/放弃候选版本|Discard candidate/}).click();
      await unavailable.waitFor({state:'detached'});
      await importPackage.click();
      await manager.getByRole('button',{name:/暂存更新|Stage update/}).click();
      await apply.waitFor();
      assert.equal(await apply.isDisabled(),true);
      const updateApproval = details.getByRole('checkbox',{name:/批准候选版本的联网范围|Approve the candidate's network scopes/});
      const previewImpact = details.getByRole('button',{name:/预览升级影响|Preview update impact/});
      assert.equal(await updateApproval.isDisabled(),true);
      await previewImpact.click();
      await details.getByText(/retired/).waitFor();
      const summary = details.locator('.plugin-update-impact');
      for (const value of ['Original → New author','2.0 → 2.1','network.redirect','no-tasks','old-download','m4a, mp3']) {
        assert.ok((await summary.innerText()).includes(value),value);
      }
      const migratedGain = details.getByRole('group',{name:/请选择新版配置值|Choose values for the new version/})
        .getByRole('spinbutton',{name:'Gain'});
      await migratedGain.fill('5');
      await updateApproval.check();
      await page.evaluate(()=>window.__qaAdvanceRepository());
      assert.equal(await updateApproval.isChecked(),true);
      assert.equal(await migratedGain.inputValue(),'5');
      assert.equal(await apply.isEnabled(),true);
      await page.evaluate(()=>window.__qaRotateSourceAuthority());
      await previewImpact.waitFor();
      assert.equal(await updateApproval.isChecked(),false);
      assert.equal(await apply.isDisabled(),true);
      await previewImpact.click();
      await updateApproval.check();
      assert.equal(await migratedGain.inputValue(),'3');
      await migratedGain.fill('7');
      await apply.click();
      assert.equal(await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='pluginUpdate').length),0);
      await migratedGain.fill('4');
      await page.evaluate(()=>{ window.__qaConcurrentEdit = true; });
      await apply.click();
      await manager.getByText(/升级影响未变|Impact is unchanged/).waitFor();
      assert.equal(await updateApproval.isChecked(),true);
      assert.equal(await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='pluginUpdate').length),1);
      assert.equal(await migratedGain.inputValue(),'4');
      await page.evaluate(()=>{ window.__qaChangeTasks = true; });
      await apply.click();
      await previewImpact.waitFor();
      assert.equal(await apply.isDisabled(),true);
      assert.equal(await updateApproval.isChecked(),false);
      await previewImpact.click();
      await updateApproval.check();
      await page.evaluate(()=>window.__qaAdvanceRepository());
      await apply.click();
      await audio.getByText(/v1\.2\.0/).waitFor();
      const update = await page.evaluate(()=>window.__qaRequests.filter(x=>x.op==='pluginUpdate').at(-1));
      assert.deepEqual(update.settingsOverrides,{gain:3});
      assert.deepEqual(update.domains,report.plugin.networkDomains);
      assert.deepEqual(update.mediaDelivery,report.plugin.mediaDelivery);
      await page.evaluate(()=>window.__qaBackgroundSourceFault());
      await audio.getByText(/需要处理|Needs attention/).waitFor();
      await details.getByText('Fixture source stopped after a handler error').waitFor();
      const retry = details.getByRole('button',{name:/^(重试|Retry)$/});
      assert.equal(await retry.isDisabled(),true);
      await details.getByRole('checkbox',{name:/批准上述解析域名和媒体传输范围|Approve the listed lookup domains and media scopes/}).check();
      await retry.click();
      await audio.getByText(/已启用|Enabled/).waitFor();
      await details.getByText('Fixture source stopped after a handler error').waitFor();
      await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click();
      await view.locator('select').first().selectOption(report.plugin.id+'/bilibili');
      await view.getByRole('textbox').fill('BV1GJ411x7h7');
      await view.getByRole('button',{name:/^(解析|Resolve)$/}).click();
      await view.getByRole('checkbox',{name:/Bilibili QA media/}).waitFor();
      await page.getByRole('button',{name:/^(插件管理|Plugin Manager)$/}).click();
      await audio.click();
      assert.equal(await details.getByText('Fixture source stopped after a handler error').count(),0);
      await details.getByRole('button',{name:/^(停用|Disable)$/}).click();
      await details.getByText(/权限已撤销|Access has been revoked/).waitFor();
      assert.match(await audio.innerText(),/正在处理|Working/);
      await page.evaluate(()=>window.__qaTimeoutCleanup());
      await manager.getByRole('alert').getByText('Fixture download still stopping').waitFor();
      assert.match(await audio.innerText(),/需要处理|Needs attention/);
      await details.getByText(/^(扩展包详情|Package details)$/).click();
      assert.equal(await uninstall.isDisabled(),true);
      await page.evaluate(()=>window.__qaFinishCleanup());
      await details.getByRole('button',{name:/刷新维护状态|Refresh maintenance status/}).click();
      await audio.getByText(/已停用|Disabled/).waitFor();
      assert.equal(await uninstall.isEnabled(),true);
      await details.getByRole('checkbox',{name:/保留参数供同一版本重装时恢复|Keep settings for reinstalling this exact package/}).check();
      await uninstall.click();
      await audioHeading.waitFor({state:'detached'});
      await installBundled.waitFor();
      const removal = await page.evaluate(id=>window.__qaRequests.find(x=>x.op==='remove' && x.id===id),report.plugin.id);
      assert.equal(removal.keepSettings,true);
      await page.getByRole('button',{name:/^(下载缓存|Downloads)$/}).click();
      const missingTask = page.locator('.plugin-audio-row').filter({hasText:'Old locator'});
      await missingTask.getByText(/来源已卸载|Source uninstalled/).waitFor();
      assert.equal(await missingTask.getByRole('checkbox').count(),0);
      assert.equal(await missingTask.getByRole('button',{name:/^(继续|Continue|重新解析|Resolve again)$/}).count(),0);
      await page.locator('.plugin-audio-row').filter({hasText:'Bilibili QA media'}).waitFor();
      await verifyThemePlaybackContinuity(page);
      await page.evaluate(()=>window.__qaInstallLyrics());
      await page.locator('.lyric-match-button').click();
      const dialog = page.getByRole('dialog',{name:isWindows ? 'Match lyrics' : '匹配歌词'});
      await dialog.locator('.section-kicker').filter({hasText:isWindows ? 'Online lyrics' : '联网歌词'}).waitFor();
      await dialog.getByRole('combobox').selectOption(`${lyricsReport.plugin.id}/${lyricsReport.plugin.contributions[0].id}`);
      await dialog.locator('.section-kicker').filter({hasText:isWindows ? 'Lyrics source' : '歌词来源'}).waitFor();
      const searchLyrics = dialog.getByRole('button',{name:isWindows ? 'Search' : '搜索',exact:true});
      const preview = dialog.getByRole('button',{name:isWindows ? 'Preview lyrics' : '预览歌词'});
      const applyLyric = dialog.getByRole('button',{name:isWindows ? 'Apply to current track' : '应用到当前歌曲'});
      const sourceChanged = dialog.getByText(isWindows ? 'The lyrics source changed. Search again.' : '歌词来源已变更，请重新搜索。');
      await page.evaluate(() => { window.__qaLyricsRequireSignIn = true; });
      await searchLyrics.click();
      await dialog.getByText(isWindows ? 'The lyrics source requires sign-in.' : '插件来源要求登录。').waitFor();
      await searchLyrics.click();
      await preview.click();
      await applyLyric.waitFor();
      await page.evaluate(()=>window.__qaAdvanceRepository());
      assert.equal(await applyLyric.isVisible(),true);
      await page.evaluate(id=>window.__qaRotateSourceAuthority(id,true),lyricsReport.plugin.id);
      await sourceChanged.waitFor();
      assert.equal(await applyLyric.count(),0);
      await searchLyrics.click();
      await page.evaluate(()=>{window.__qaHoldLyricPreview = true;});
      await preview.click();
      await page.waitForFunction(()=>typeof window.__qaReleaseLyricPreview === 'function');
      await page.evaluate(id=>window.__qaRotateSourceAuthority(id),lyricsReport.plugin.id);
      await sourceChanged.waitFor();
      const releaseIndex = await page.evaluate(()=>{
        window.__qaReleaseLyricPreview();
        return window.__qaRequests.length;
      });
      await page.waitForFunction(index=>window.__qaRequests.slice(index).some(request=>request.op==='sourceSnapshot'),releaseIndex);
      assert.equal(await applyLyric.count(),0);
      assert.equal(await page.evaluate(()=>window.__qaRequests.some(request=>request.op==='sourceApply')),false);
      await searchLyrics.click();
      await preview.click();
      await applyLyric.click();
      await dialog.waitFor({state:'detached'});
      await page.getByText(isWindows ? 'Lyrics saved · 1 lines' : '歌词已保存（1 行）',{exact:true}).waitFor({state:'attached'});
      const lyricRequests = await page.evaluate(()=>window.__qaRequests.filter(request =>
        ['sourceSearch','sourceFetch','sourceApply'].includes(request.op)));
      const [lookup, fetched, applied] = lyricRequests.slice(-3);
      assert.deepEqual([lookup.op, fetched.op, applied.op], ['sourceSearch','sourceFetch','sourceApply']);
      assert.equal(applied.query, lookup.query);
      assert.equal(applied.query, fetched.query);
      assert.equal(applied.preview,'qa-preview');
    }
    assert.deepEqual(errors,[]);
    await context.close();
    console.log(JSON.stringify({platform, engine, enabled, scenario, result:'pass', actualProductionFrontend:true, mockedIpc:true}));
  }
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}

async function startHostPlayback(page) {
  await page.getByRole('button',{name:/^(主页|Home)$/}).click();
  await page.getByRole('button',{name:/QA renderer continuity/}).first().click();
  await page.locator('.mini-player').click();
  const player = page.locator('.player-page-layer:not(.is-restoring)');
  await player.waitFor();
  const effectControl = player.locator('.effect-control');
  if (await effectControl.getAttribute('aria-expanded') === 'false') await effectControl.press('Enter');
  await player.locator('#effect-picker:not(.is-closing)').waitFor();
  const expected = BUILT_IN_THEMES.map(theme => theme.id);
  const choices = player.locator('#effect-picker .effect-choice .effect-thumbnail:not(.external)');
  assert.deepEqual(await choices.evaluateAll((items, ids) =>
    items.map(item => ids.find(id => item.classList.contains(id))), expected), expected);
  await player.locator('#effect-picker:not(.is-closing) .effect-choice:has(.effect-thumbnail.spectrum)').click();
  await page.waitForFunction(() => {
    const {audio,draws} = window.__qaPlaybackProbe;
    const canvas = document.querySelector('.spectrum-ring-canvas');
    return (draws.get(canvas) ?? 0) > 5 && audio.some(({media}) => !media.paused && media.currentTime > 1);
  }, null, {timeout:8000}).catch(async error => {
    const state = await page.evaluate(() => {
      const {audio,draws,setups} = window.__qaPlaybackProbe;
      const canvas = document.querySelector('.spectrum-ring-canvas');
      return {
        canvas: Boolean(canvas), draws:draws.get(canvas), setups:setups.get(canvas),
        shell:document.querySelector('.player-shell')?.className,
        visual:document.querySelector('.visual-layer')?.innerHTML.slice(0,350),
        audio:audio.map(({media,loads})=>({src:media.currentSrc,time:media.currentTime,
          paused:media.paused,error:media.error?.message,loads})),
      };
    });
    throw Error(`Waiting for real audio and spectrum rendering: ${JSON.stringify(state)}`, {cause:error});
  });
  const playback = await page.evaluate(() => {
    const {audio,draws,setups} = window.__qaPlaybackProbe;
    const sample = audio.find(({media}) => !media.paused);
    const canvas = document.querySelector('.spectrum-ring-canvas');
    window.__qaContinuity = {
      sample, canvas, layer:canvas.closest('.visual-layer'), src:sample.media.currentSrc,
      loads:sample.loads, setups:setups.get(canvas), audioCount:audio.length,
    };
    return { time:sample.media.currentTime, frames:draws.get(canvas) };
  });
  assert.ok(playback.frames > 5);
  return playback;
}

async function continuity(page, stage) {
  const previous = await page.evaluate(() => {
    const {sample,canvas,layer,src,loads,setups,audioCount} = window.__qaContinuity;
    const probe = window.__qaPlaybackProbe;
    return {
      time:sample.media.currentTime, frames:probe.draws.get(canvas),
      sameRenderer:canvas === document.querySelector('.spectrum-ring-canvas')
        && layer === document.querySelector('.visual-layer') && setups === probe.setups.get(canvas),
      sameAudio:!sample.media.paused && sample.media.currentSrc === src
        && sample.loads === loads && probe.audio.length === audioCount,
    };
  });
  assert.ok(previous.sameRenderer && previous.sameAudio, `${stage}: ${JSON.stringify(previous)}`);
  return previous;
}

async function verifyThemePlaybackContinuity(page) {
  const playback = await startHostPlayback(page);
  let previous = playback;
  for (const stage of ['installed','selected','disabled','removed']) {
    await page.evaluate(stage => window.__qaThemeLifecycle(stage), stage);
    await page.waitForFunction(({stage,previous}) => {
      const {sample,canvas} = window.__qaContinuity;
      const shell = document.querySelector('.player-page-layer')?.parentElement;
      const themed = shell?.hasAttribute('data-interface-theme');
      const image = shell?.style.getPropertyValue('--interface-background').includes('blob:');
      return themed === (stage === 'selected') && image === (stage === 'selected')
        && window.__qaInterfaceImages.live.size === (stage === 'selected' ? 1 : 0)
        && window.__qaPlaybackProbe.draws.get(canvas) > previous.frames
        && sample.media.currentTime > previous.time;
    }, {stage,previous}, {timeout:5000});
    previous = await continuity(page, stage);
    if (stage === 'selected') {
      assert.ok(await page.evaluate(async () => {
        const image = new Image();
        image.src = window.__qaInterfaceImages.live.values().next().value;
        await image.decode();
        return image.naturalWidth > 0;
      }));
    }
  }
  const created = await page.evaluate(() => {
    window.__qaHoldThemeImage = true;
    window.__qaThemeLifecycle('selected');
    return window.__qaInterfaceImages.created;
  });
  await page.waitForFunction(() => typeof window.__qaReleaseThemeImage === 'function');
  await page.evaluate(() => window.__qaThemeLifecycle('removed'));
  await page.waitForFunction(() => !document.querySelector('[data-interface-theme]'));
  await page.evaluate(() => window.__qaReleaseThemeImage());
  await page.waitForFunction(() => window.__qaThemeImageResponseSent);
  const images = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const {live,created,released} = window.__qaInterfaceImages;
    return {live:live.size,created,released};
  });
  assert.deepEqual(images,{live:0,created,released:created});
}
