import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
const raw = process.argv[2], ffmpeg = process.argv[3] ?? 'ffmpeg';
if (!raw || !path.isAbsolute(raw)) throw Error('Usage: node scripts/encode-built-in-previews.mjs <absolute-raw-directory> [ffmpeg-binary]');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'src/assets/effect-previews');
mkdirSync(output, {recursive:true});
const ids = ['spatial','ocean','wave','particles','spectrum','tunnel','earth','rain','prism'];
const themeFiles = ['SpatialLyricsTheme','OceanGridTheme','WaveTheme','ParticlesTheme','SpectrumRingTheme','TunnelGridTheme','MatrixEarthTheme','RainWindowTheme','PrismLyricsTheme'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const manifest = {width:224,height:224,fps:12,durationSeconds:4,codec:'H.264 Baseline / yuv420p',audio:false,maxSimultaneousPreviews:2,source:'Actual built-in renderers; synthetic audio analysis input; rain uses the bundled source video',effects:[]};
for (const [index,id] of ids.entries()) {
  const source = id === 'rain' ? path.join(root,'src/assets/rainwindow.mp4') : ['mp4','webm'].map(ext=>path.join(raw,`${id}.${ext}`)).find(existsSync);
  if (!source) throw Error(`Missing capture: ${id}`);
  const clip = path.join(output,`${id}.mp4`), poster = path.join(output,`${id}.jpg`);
  execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-y','-ss',id === 'rain' ? '0' : '0.1667','-i',source,'-t','4','-an','-vf',id === 'earth' ? 'fps=12,crop=180:180:22:22,scale=224:224,eq=gamma=1.5,format=yuv420p' : 'fps=12,scale=224:224:force_original_aspect_ratio=increase,crop=224:224,format=yuv420p','-c:v','libx264','-profile:v','baseline','-level','3.0','-crf','25','-preset','medium','-movflags','+faststart',clip]);
  execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-y','-i',clip,'-frames:v','1','-q:v','4',poster]);
  const videoBytes = statSync(clip).size, posterBytes = statSync(poster).size;
  if (videoBytes>300000 || posterBytes>50000) throw Error(`${id} exceeds the preview asset budget`);
  manifest.effects.push({id,videoBytes,posterBytes,sha256:hash(clip),rendererSha256:hash(path.join(root,'src/themes',`${themeFiles[index]}.tsx`)),thumbnailTreatment:id === 'earth' ? 'Center crop and gamma 1.5 for small-screen legibility' : 'Square crop and downsample'});
}
manifest.totalBytes=manifest.effects.reduce((sum,item)=>sum+item.videoBytes+item.posterBytes,0);
writeFileSync(path.join(output,'manifest.json'),`${JSON.stringify(manifest,null,2)}\n`);
console.log(JSON.stringify(manifest,null,2));
