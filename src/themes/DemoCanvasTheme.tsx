import { useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import demoDocument from "../demo/musicplayer_ocean_cohesive_wave_grid.html?raw";
import threeSource from "../demo/three.min.js?raw";
import type { AnalysisFrame } from "../types";

type Mode = "grid" | "wave" | "particles";
type Props = { mode: Mode; analysisRef: RefObject<AnalysisFrame>; playing: boolean };

function makeDocument(mode: Mode) {
  const bridge = `<style>#startOverlay,#controls,#lyricsContainer{display:none!important}</style><script>
  (function(){
    var frame={frequency:null,time:null,playing:false};
    window.addEventListener('message',function(event){var next=event.data;if(!next||next.type!=='nanomusic-analysis')return;frame=next;isPlaying=!!next.playing;});
    window.addEventListener('load',function(){
      startExperience();
      analyser={getByteFrequencyData:function(target){target.fill(0);if(frame.frequency)target.set(frame.frequency.subarray(0,target.length));},getByteTimeDomainData:function(target){target.fill(128);if(frame.time)target.set(frame.time.subarray(0,target.length));}};
      mode='${mode}';
    });
  })();
  </script>`;
  return demoDocument.replace('<script src="three.min.js"></script>', `<script>${threeSource}</script>`).replace("</body>", `${bridge}</body>`);
}

// Executes the provided demo renderer verbatim; the bridge only replaces its audio input.
export default function DemoCanvasTheme({ mode, analysisRef, playing }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const source = useMemo(() => makeDocument(mode), [mode]);
  useEffect(() => {
    let animation = 0;
    let previous = 0;
    const push = (now: number) => {
      if (now - previous > 32) {
        previous = now;
        const frame = analysisRef.current;
        frameRef.current?.contentWindow?.postMessage({ type: "nanomusic-analysis", frequency: frame?.frequency, time: frame?.timeDomain, playing }, "*");
      }
      animation = requestAnimationFrame(push);
    };
    animation = requestAnimationFrame(push);
    return () => cancelAnimationFrame(animation);
  }, [analysisRef, playing]);
  return <iframe ref={frameRef} title={`${mode} 原始特效`} className="demo-visual-frame" srcDoc={source} />;
}
