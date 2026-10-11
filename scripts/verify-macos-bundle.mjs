import { readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'darwin') throw Error('Run this bundle verification on macOS');
const app = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'src-tauri/target/release/bundle/macos/NanoMusic.app');
const universal = process.argv.includes('--universal');
const binDirectory = join(app, 'Contents/MacOS');
const files = readdirSync(binDirectory);
if (files.length !== 1 || files[0] !== 'nanomusic') throw Error(`Unexpected bundled executables: ${files.join(', ')}`);
const binary = join(binDirectory, 'nanomusic');
const architectures = execFileSync('lipo', ['-archs', binary], {encoding:'utf8'}).trim().split(/\s+/);
if (universal && (!architectures.includes('arm64') || !architectures.includes('x86_64'))) throw Error('Universal bundle must contain arm64 and x86_64');
execFileSync('codesign', ['--verify','--deep','--strict',app], {stdio:'inherit'});
const info = execFileSync('plutil', ['-convert','json','-o','-',join(app,'Contents/Info.plist')], {encoding:'utf8'});
const plist = JSON.parse(info);
console.log(JSON.stringify({app,architectures,executables:files,version:plist.CFBundleShortVersionString,minimumSystemVersion:plist.LSMinimumSystemVersion,signature:'verified'},null,2));
