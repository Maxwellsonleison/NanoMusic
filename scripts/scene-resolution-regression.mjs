// Isolated macOS WKWebView test. Uses ephemeral preferences and synthetic scenes.
import { createServer } from 'vite';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
const args = process.argv.slice(2), output = args[args.indexOf('--out') + 1];
if (process.platform !== 'darwin' || !args.includes('--out') || !path.isAbsolute(output ?? '')) throw Error('macOS and --out NEW_ABSOLUTE_DIRECTORY required');
await mkdir(output);
const temporary = await mkdtemp(path.join(os.tmpdir(), 'nanomusic-resolution-'));
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MacPerformanceSettings } from '/src/MacSystemSettings.tsx';
import { SceneRuntime } from '/src/lib/scene/sceneRuntime.ts';
import { parseSceneIr } from '/src/lib/scene/sceneIr.ts';
import { compileRenderGraph } from '/src/lib/scene/sceneRenderGraph.ts';
import { resolveMacVisualPolicy, setMacVisualPolicy } from '/src/lib/macVisualPolicy.ts';
import { readPreference, writePreference } from '/src/lib/preferences.ts';
import '/src/styles.css'; import '/src/macos.css';
const report={stages:[],errors:[]}, check=(ok,message)=>{if(!ok)throw Error(message)}, delay=()=>new Promise(r=>setTimeout(r,60));
const system={visible:true,reduceMotion:false,lowPower:false,scaleFactor:1}, options={mode:'auto',player:true,playing:true,reduceMotion:false,documentVisible:true};
let scale=0,pending=Promise.resolve(),runtime;
const ui=createRoot(document.getElementById('settings')),canvas=document.getElementById('scene');
window.addEventListener('error',event=>report.errors.push(event.message));
function settings(){ui.render(React.createElement(MacPerformanceSettings,{snapshot:{language:'zh',macRenderMode:'auto',macSceneRenderScale:scale,macVisualSystem:system,macVisualPolicy:resolveMacVisualPolicy(system,{...options,sceneRenderScale:scale})},onChange:()=>{},onSceneRenderScaleChange:value=>{scale=value;setMacVisualPolicy(resolveMacVisualPolicy(system,{...options,sceneRenderScale:value}));pending=writePreference('macSceneRenderScale',value);settings()}}))}
async function choose(value){const select=document.querySelectorAll('select')[1];select.value=String(value);select.dispatchEvent(new Event('change',{bubbles:true}));await pending;await delay();check(await readPreference('macSceneRenderScale')===value,'scale did not save')}
async function load(width,height){
 const manifest={assets:[],dependencies:{materials:[],nodes:['background','foreground'].map(id=>({id,model:{kind:'solid-layer',source:'builtin',solidLayer:true,fullscreen:false,passthrough:false,autosize:false,noPadding:false},materials:[],shaders:[],compatibility:'fully-supported'}))}};
 const ir=parseSceneIr({general:{orthogonalprojection:{width,height}},objects:[{id:'background',image:'models/util/solidlayer.json',origin:[width/2,height/2,0].join(' '),size:[width,height].join(' '),color:'0.06 0.12 0.2'},{id:'foreground',image:'models/util/solidlayer.json',origin:[width/2,height/2,0].join(' '),size:[width*.45,height*.45].join(' '),color:'0.2 0.65 0.95'}]},manifest);
 await runtime.load(ir,new Map(),compileRenderGraph(ir,manifest));
}
async function stage(name){runtime.render(true);await delay();const status=runtime.graphBackendStatus(),frame=runtime.dumpFinalCompositeTarget(),i=(Math.floor(frame.height/2)*frame.width+Math.floor(frame.width/2))*4;check(frame.pixels[i+2]>30&&frame.pixels[i+3]>200,name+': missing pixels');check(status.criticalOutputCoverage.coverage===1,name+': incomplete graph');check(!runtime.renderer.getContext().isContextLost(),name+': context lost');report.stages.push({name,...status.resolution,gpu:status.gpuMemory,textures:runtime.renderer.info.memory.textures});return status}
try{
 check(await readPreference('macSceneRenderScale')===undefined,'store is not isolated');setMacVisualPolicy(resolveMacVisualPolicy(system,options));settings();
 runtime=new SceneRuntime(canvas,{macMediaCompatibility:true});runtime.resize(960,540);await load(640,360);
 check((await stage('default')).resolution.pixelRatio===1,'incorrect default');await delay();
 check(document.querySelectorAll('select')[1].value==='0','default option not selected');
 for(const value of [2,3,4]){await choose(value);const state=await stage('scale-'+value);check(state.resolution.pixelRatio===value&&state.resolution.width===960*value,'incorrect scale');check(state.gpuMemory.graphRenderScale===1.5*value,'SceneColor remained capped')}
 const textures=runtime.renderer.info.memory.textures;
 for(let i=0;i<8;i++){await choose([0,2,3,4][i%4]);await stage('switch-'+i);check(runtime.renderer.info.memory.textures<=textures,'switch leaked textures')}
 await choose(2);runtime.resize(3840,2160);const large=await stage('large-window');check(large.resolution.width*large.resolution.height<=8388608,'pixel budget exceeded');
 runtime.resize(960,540);await load(32768,512);check((await stage('ultrawide')).gpuMemory.graphRenderScale*32768<=8193,'dimension budget exceeded');
 await load(1920,1080);runtime.resize(1600,900);const target=runtime.createColorPassTarget(3840,2160);runtime.resize(1600,900);check(target.width===3200&&target.height===1800,'compatibility buffer did not grow');
 await choose(0);check(target.width===1600&&target.height===900,'compatibility buffer did not restore');await stage('restored-default');
 setMacVisualPolicy(undefined);const ratio=runtime.renderer.getPixelRatio();runtime.resize(960,540);check(runtime.renderer.getPixelRatio()===ratio,'non-Mac path changed');await stage('no-mac-policy');
 await choose(3);await stage('final-3x');report.passed=report.errors.length===0;
}catch(error){report.errors.push(String(error));report.passed=false}
window.webkit.messageHandlers.result.postMessage(JSON.stringify(report));
`;
const html = '<html><head><meta charset="utf-8"></head><body class="player-shell is-macos" style="overflow:auto;padding:24px"><div id="settings"></div><canvas id="scene" style="width:960px;height:540px;display:block;margin-top:16px"></canvas><script type="module" src="/@resolution-qa"></script></body></html>';
const server = await createServer({ server: { port: 0, host: '127.0.0.1' }, plugins: [{
  name: 'resolution-qa', resolveId(id) { if (id === '/@resolution-qa') return '\0resolution-qa'; },
  load(id) { if (id === '\0resolution-qa') return source; },
  configureServer(server) { server.middlewares.use('/__resolution-qa', async (_request, response) => {
    try { response.setHeader('Content-Type', 'text/html'); response.end(await server.transformIndexHtml('/__resolution-qa', html)); }
    catch (error) { response.statusCode = 500; response.end(String(error)); }
  }); },
}] });
const swift = String.raw`
import AppKit
import WebKit
let output=CommandLine.arguments[2]
class Handler: NSObject, WKScriptMessageHandler {
 var web: WKWebView!
 func userContentController(_ controller: WKUserContentController,didReceive message: WKScriptMessage) {
  guard let text=message.body as? String else { return }
  try! text.write(toFile:output+"/report.json",atomically:true,encoding:.utf8)
  web.takeSnapshot(with:nil) { image,error in
   if let image=image,let data=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:data),let png=bitmap.representation(using:.png,properties:[:]) { try? png.write(to:URL(fileURLWithPath:output+"/settings.png")) }
   NSApp.terminate(nil)
  }
 }
}
let app=NSApplication.shared
app.setActivationPolicy(.accessory)
let handler=Handler(),config=WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(handler,name:"result")
let web=WKWebView(frame:NSRect(x:0,y:0,width:1100,height:980),configuration:config)
handler.web=web
let window=NSWindow(contentRect:web.frame,styleMask:[.titled,.closable],backing:.buffered,defer:false)
window.title="NanoMusic Resolution QA";window.contentView=web;window.orderFrontRegardless()
web.load(URLRequest(url:URL(string:CommandLine.arguments[1])!))
DispatchQueue.main.asyncAfter(deadline:.now()+90){exit(2)}
app.run()
`;
await writeFile(path.join(temporary, 'probe.swift'), swift);
try {
  await server.listen();
  const port = server.httpServer.address().port;
  const child = spawn('swift', [path.join(temporary, 'probe.swift'), `http://127.0.0.1:${port}/__resolution-qa`, output], { stdio: 'inherit' });
  const code = await new Promise(resolve => child.once('exit', resolve));
  if (code) throw Error(`WKWebView probe exited ${code}`);
  const report = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
  console.log(JSON.stringify({ passed: report.passed, stages: report.stages.length, errors: report.errors, output }));
  if (!report.passed) process.exitCode = 1;
} finally { await server.close(); }
