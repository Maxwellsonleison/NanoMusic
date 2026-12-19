// Development-only entry: records the actual built-in renderers, one at a time.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import PrismLyricsTheme from "../themes/PrismLyricsTheme";
import SpatialLyricsTheme from "../themes/SpatialLyricsTheme";
import OceanGridTheme from "../themes/OceanGridTheme";
import WaveTheme from "../themes/WaveTheme";
import ParticlesTheme from "../themes/ParticlesTheme";
import SpectrumRingTheme from "../themes/SpectrumRingTheme";
import TunnelGridTheme from "../themes/TunnelGridTheme";
import MatrixEarthTheme from "../themes/MatrixEarthTheme";
import type { AnalysisFrame, LyricLine, ThemeId } from "../types";
import "../styles.css";
const ids: ThemeId[] = ["spatial","ocean","wave","particles","spectrum","tunnel","earth","prism"];
const lyrics: LyricLine[] = ["音乐与画面", "让每一首歌", "都有自己的画面", "跟随旋律", "自在聆听"].map((text,i)=>({time:i*1.6,text}));
const sleep = (ms:number)=>new Promise(resolve=>window.setTimeout(resolve,ms));
function Capture() {
  const host=useRef<HTMLDivElement>(null), output=useRef<HTMLCanvasElement>(null);
  const analysisRef=useRef<AnalysisFrame>({source:"nanomusic-current-media",sourceActive:true,frequency:new Uint8Array(1024),timeDomain:new Uint8Array(1024),energy:0,bass:0,mid:0,treble:0,beat:0});
  const [theme,setTheme]=useState<ThemeId>("ocean"), [lyricIndex,setLyricIndex]=useState(0), [status,setStatus]=useState("Ready"), [busy,setBusy]=useState(false);
  const [prismTime, setPrismTime] = useState(0);
  const clock=useRef(performance.now());
  useEffect(()=>{let frame=0;const tick=(now:number)=>{const t=(now-clock.current)/1000,a=analysisRef.current;const pulse=(Math.sin(t*Math.PI*2)+1)/2;a.energy=.3+pulse*.25;a.bass=.25+pulse*.35;a.mid=.25+Math.sin(t*3)*.15;a.treble=.2+Math.cos(t*5)*.1;a.beat=pulse>.85?(pulse-.85)*3:0;for(let i=0;i<a.frequency.length;i++){a.frequency[i]=Math.round((.3+.25*Math.sin(t*3+i*.08))*180*Math.exp(-i/650));a.timeDomain[i]=Math.round(128+70*Math.sin(i*.027+t*3)+18*Math.sin(i*.07-t*2));}setLyricIndex(Math.floor(t/1.6)%lyrics.length);if(theme==="prism")setPrismTime(t%(lyrics.length*1.6));frame=requestAnimationFrame(tick);};frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame);},[theme]);
  const record=async()=>{
    setBusy(true);
    try {
      const mime=["video/mp4;codecs=avc1.42E01E","video/mp4","video/webm;codecs=vp8","video/webm"].find(value=>MediaRecorder.isTypeSupported(value));
      if(!mime)throw Error("No supported MediaRecorder codec");
      const requested = new URLSearchParams(location.search).get("themes")?.split(",");
      for(const id of ids.filter(id => !requested || requested.includes(id))){
        setTheme(id);clock.current=performance.now();setStatus(`Warming up ${id}`);await sleep(id === "earth" ? 30000 : 1200);
        const source=host.current?.querySelector<HTMLCanvasElement>("canvas"), canvas=output.current!;
        if(!source)throw Error(`Missing canvas: ${id}`);
        const context=canvas.getContext("2d")!;
        let paintFrame=0;const draw=()=>{context.fillStyle=id === "earth" ? "#000000" : "#07070b";context.fillRect(0,0,224,224);context.drawImage(source,0,0,224,224);paintFrame=requestAnimationFrame(draw);};draw();
        const stream=canvas.captureStream(12), recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:420000}), chunks:BlobPart[]=[];
        recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
        const finished=new Promise<Blob>((resolve,reject)=>{recorder.onstop=()=>resolve(new Blob(chunks,{type:mime}));recorder.onerror=()=>reject(Error(`Recorder failed: ${id}`));});
        let blob:Blob;
        try {setStatus(`Recording ${id}`);recorder.start();await sleep(4600);recorder.stop();blob=await finished;}
        finally {cancelAnimationFrame(paintFrame);if(recorder.state!=="inactive")recorder.stop();stream.getTracks().forEach(track=>track.stop());}
        const response=await fetch(`/__theme_preview/${id}`,{method:"POST",headers:{"Content-Type":mime},body:blob});if(!response.ok)throw Error(await response.text());
      }
      setStatus("Complete: real renderer recordings saved");
    }catch(error){setStatus(`Failed: ${String(error)}`);}finally{setBusy(false);}
  };
  const props={analysisRef,playing:true};
  return <main style={{padding:20}}><header style={{display:"flex",alignItems:"center",gap:24,marginBottom:16}}><button disabled={busy} onClick={()=>void record()}>Record all</button><output role="status">{status}</output></header><div ref={host} style={{position:"relative",width:640,height:640,background:"#07070b"}} key={theme}>{theme==="prism"?<PrismLyricsTheme analysisRef={analysisRef} time={prismTime} running lyrics={lyrics} lyricIndex={lyricIndex} title="NanoMusic"/>:theme==="spatial"?<SpatialLyricsTheme {...props} lyrics={lyrics} lyricIndex={lyricIndex}/>:theme==="ocean"?<OceanGridTheme {...props}/>:theme==="wave"?<WaveTheme {...props}/>:theme==="particles"?<ParticlesTheme {...props}/>:theme==="spectrum"?<SpectrumRingTheme {...props} text=""/>:theme==="tunnel"?<TunnelGridTheme {...props}/>:<MatrixEarthTheme {...props} lyrics={[]} lyricIndex={0}/>}</div><canvas ref={output} width={224} height={224} style={{position:"absolute",left:700,top:90,width:224,height:224,background:"#07070b"}}/></main>;
}
createRoot(document.getElementById("root")!).render(<Capture/>);
