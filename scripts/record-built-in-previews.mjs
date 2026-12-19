import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
const output = process.argv[2];
if (!output || !path.isAbsolute(output)) throw Error('Usage: node scripts/record-built-in-previews.mjs <absolute-raw-output-directory>');
await mkdir(output, {recursive:true});
const ids = new Set(['spatial','ocean','wave','particles','spectrum','tunnel','earth','prism']);
const server = await createServer({
  server:{port:1421,strictPort:true,host:'127.0.0.1'},
  plugins:[{name:'theme-preview-output',configureServer(server){
    server.middlewares.use(async (request,response,next)=>{
      const match = request.url?.match(/^\/__theme_preview\/([a-z]+)$/);
      if (!match) return next();
      if (request.method !== 'POST' || !ids.has(match[1]) || request.headers.origin !== 'http://127.0.0.1:1421') {response.statusCode=400;response.end();return;}
      try {
        const chunks=[]; let size=0;
        for await (const chunk of request) {size+=chunk.length;if(size>12*1024*1024) throw Error('Recording too large');chunks.push(chunk);}
        const extension=request.headers['content-type']?.startsWith('video/mp4')?'mp4':'webm';
        await writeFile(path.join(output,`${match[1]}.${extension}`),Buffer.concat(chunks));
        console.log(`${match[1]}: ${size} bytes (${extension})`);
        response.end('saved');
      } catch(error) {response.statusCode=500;response.end(String(error));}
    });
  }}],
});
await server.listen();
console.log('Open http://127.0.0.1:1421/scripts/theme-preview-capture.html and click Record all.');
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,async()=>{await server.close();process.exit(0);});
