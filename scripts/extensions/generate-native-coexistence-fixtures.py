"""Owned bounded native matrix fixtures. No user media or external downloads."""
import sys, argparse, hashlib, importlib.util, json, math, shutil, struct, subprocess, wave
from pathlib import Path
p = argparse.ArgumentParser()
p.add_argument('--out', required=True, type=Path)
p.add_argument('--audio-seconds', type=int, default=600)
p.add_argument('--ffmpeg', default='ffmpeg', help='FFmpeg executable for Windows MP4 composition')
p.add_argument('--format2', action='store_true', help='Include historical packages for the separate management matrix')
args = p.parse_args()
root = args.out
if args.audio_seconds < 600 or args.audio_seconds > 3600:p.error('--audio-seconds must be 600..3600')
if not root.is_absolute():p.error('--out must be absolute')
root.mkdir() # never overwrite a prior run
repo=Path(__file__).resolve().parents[2]
media=root/'media';media.mkdir()
with wave.open(str(media/'Coex Audio.wav'),'wb') as f:
    f.setparams((1,2,8000,0,'NONE','not compressed'))
    second=b''.join(struct.pack('<h',int(1000*math.sin(2*math.pi*220*i/8000))) for i in range(8000))
    for _ in range(args.audio_seconds):f.writeframesraw(second)
(media/'Coex Audio.lrc').write_text('\n'.join(f'[{n//60:02}:{n%60:02}.00]Native coexistence line {n//10+1}' for n in range(0,args.audio_seconds,10))+'\n')
if sys.platform == 'win32':
    r = subprocess.run([args.ffmpeg, '-nostdin', '-v', 'error', '-stream_loop', '-1',
                        '-i', str(repo/'src/assets/rainwindow.mp4'), '-map', '0:v:0',
                        '-c:v', 'copy', '-t', '120', str(media/'Coex Movie.mp4')],
                       capture_output=True, text=True, timeout=90)
else:
# Reuse the project's owned video; compose 120 seconds through macOS AVFoundation.
    swift=root/'compose.swift'
    swift.write_text('''import Foundation
import AVFoundation
let source=AVURLAsset(url: URL(fileURLWithPath:CommandLine.arguments[1]))
let composition=AVMutableComposition()
let track=composition.addMutableTrack(withMediaType:.video,preferredTrackID:kCMPersistentTrackID_Invalid)!
let original=source.tracks(withMediaType:.video)[0]
let end=CMTime(seconds:120,preferredTimescale:600)
var cursor=CMTime.zero
while cursor<end {
 let length=CMTimeMinimum(source.duration,end-cursor)
 try track.insertTimeRange(CMTimeRange(start:.zero,duration:length),of:original,at:cursor)
 cursor=cursor+length
}
track.preferredTransform=original.preferredTransform
let exporter=AVAssetExportSession(asset:composition,presetName:AVAssetExportPresetPassthrough)!
exporter.outputURL=URL(fileURLWithPath:CommandLine.arguments[2])
exporter.outputFileType = .mp4
exporter.exportAsynchronously { if exporter.status == .completed {print("owned-video-composed");exit(0)};fputs(String(describing:exporter.error),stderr);exit(1) }
dispatchMain()
''')
    r=subprocess.run(['swift',str(swift),str(repo/'src/assets/rainwindow.mp4'),str(media/'Coex Movie.mp4')],capture_output=True,text=True,timeout=90)
(root/'video-composition.txt').write_text(r.stdout+r.stderr)
if r.returncode:raise RuntimeError('Video fixture export failed; inspect video-composition.txt')
visuals=root/'visuals';visuals.mkdir()
video=visuals/'video';video.mkdir();shutil.copyfile(media/'Coex Movie.mp4',video/'loop.mp4')
(video/'project.json').write_text(json.dumps({'type':'video','title':'Coex External Video','file':'loop.mp4'}))
web=visuals/'web';web.mkdir();(web/'project.json').write_text(json.dumps({'type':'web','title':'Coex External Web','file':'index.html','supportsaudioprocessing':True}))
(web/'index.html').write_text('''<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#182d42;color:#dbe7fa;font:24px system-ui}body{display:grid;place-items:center}i{display:block;width:60px;height:60px;border-radius:50%;background:#7457a0;animation:fade 3s infinite alternate}@keyframes fade{to{opacity:.3}}</style><main>Owned native web background<i></i></main><script>(()=>{const proof={type:'nano-coexistence-received',version:1,audio:0,media:0,validAudio:false,playing:false,position:0,properties:false};let last=-Infinity;const report=()=>{const now=performance.now();if(now-last<1000)return;last=now;window.parent.postMessage({...proof},'*')};window.wallpaperRegisterAudioListener?.(values=>{proof.audio++;proof.validAudio=Array.isArray(values)&&values.length===128&&values.every(v=>Number.isFinite(v)&&v>=0&&v<=1);document.body.dataset.audio=String(values.length);report()});window.wallpaperRegisterMediaPropertiesListener?.(value=>{proof.properties=value?.title==='Coex Audio';report()});window.wallpaperRegisterMediaPlaybackListener?.(value=>{proof.playing=value?.state===1;report()});window.wallpaperRegisterMediaTimelineListener?.(value=>{proof.media++;proof.position=Number.isFinite(value?.position)?value.position:0;report()})})();</script>''')
# This owned two-node PKG traverses the real extractor, decoder and Scene runtime.
spec=importlib.util.spec_from_file_location('owned_scene',repo/'scripts/scene-particle-lifecycle-fixtures.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
module.fixture(visuals,'no-movement');scene=visuals/'no-movement';manifest=json.loads((scene/'project.json').read_text());manifest['title']='Coex Native Scene';(scene/'project.json').write_text(json.dumps(manifest))
if args.format2:
    packages=root/'packages';packages.mkdir()
    for version in ['2.0.0','2.1.0']:
        d=packages/version;shutil.copytree(repo/'examples/themes/coexistence-minimal',d)
        m=json.loads((d/'manifest.json').read_text());m['version']=version;(d/'manifest.json').write_text(json.dumps(m,ensure_ascii=False,indent=2)+'\n')
        if version=='2.1.0':
            s=json.loads((d/'skin.json').read_text());s['controls']['play']['background']='#4C3895';(d/'skin.json').write_text(json.dumps(s,ensure_ascii=False,indent=2)+'\n')
files=[{'path':str(f.relative_to(root)),'bytes':f.stat().st_size,'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in sorted(root.rglob('*')) if f.is_file()]
(root/'inventory.json').write_text(json.dumps({'license':'project-owned / CC0 fixtures, no user media','functionalAudioSeconds':args.audio_seconds,'functionalVideoSeconds':120,'notPerformanceFixture':True,'files':files},indent=2)+'\n')
print(root)
