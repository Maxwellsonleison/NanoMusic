import type * as THREE from "three";

/** Explicit diagnostic only. Counts issued WebGL storage requests, NOT driver
 * physical allocations/residency. No getError/getParameter/readback in frames. */
export class SceneTargetTelemetry {
  private readonly restore: Array<() => void> = [];
  private readonly owned = new WeakSet<THREE.WebGLRenderTarget>();
  private readonly textures = new Map<WebGLTexture, { bytes: number; graph: boolean }>();
  private readonly buckets = new Map<string, { calls: number; bytes: number; graph: boolean }>();
  private readonly bound = new Map<number, WebGLTexture | null>();
  private activeUnit: number;
  private settingTarget: THREE.WebGLRenderTarget | null = null;
  private live = 0;
  private peak = 0;
  private graphLive = 0;
  private graphPeak = 0;
  private generation = 0;
  private requests = 0;
  private graphRequests = 0;
  private deletes = 0;
  private graphDeletes = 0;
  private creates = 0;
  private unknownBytes = 0;
  private requestedBytes = 0;
  private graphRequestedBytes = 0;
  private readonly contextLost = () => {
    this.generation++;this.textures.clear();this.bound.clear();this.live=this.graphLive=0;
  };
  constructor(renderer: THREE.WebGLRenderer) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    this.activeUnit = gl.TEXTURE0;
    const wrap = (object: object, key: string, factory: (original: (...args: any[]) => any) => (...args: any[]) => any) => {
      const mutable = object as Record<string, any>, original = mutable[key], wrapped = factory(original);
      mutable[key] = wrapped;this.restore.push(() => { if (mutable[key] === wrapped) mutable[key] = original; });
    };
    const ledger = this;
    for (const name of ["setRenderTarget", "initRenderTarget"]) wrap(renderer,name,old=>function(this: unknown,t: THREE.WebGLRenderTarget|null,...args:any[]){
      const previous=ledger.settingTarget;ledger.settingTarget=t;
      try{return old.call(this,t,...args);}finally{ledger.settingTarget=previous;}
    });
    wrap(gl,"activeTexture",old=>function(this:unknown,unit:number){ledger.activeUnit=unit;return old.call(this,unit);});
    wrap(gl,"bindTexture",old=>function(this:unknown,type:number,texture:WebGLTexture|null){if(type===gl.TEXTURE_2D)ledger.bound.set(ledger.activeUnit,texture);return old.call(this,type,texture);});
    wrap(gl,"createTexture",old=>function(this:unknown){ledger.creates++;return old.call(this);});
    wrap(gl,"deleteTexture",old=>function(this:unknown,texture:WebGLTexture){
      const entry=ledger.textures.get(texture);ledger.deletes++;
      if(entry){ledger.live-=entry.bytes;if(entry.graph){ledger.graphLive-=entry.bytes;ledger.graphDeletes++;}ledger.textures.delete(texture);}
      return old.call(this,texture);
    });
    for(const name of ["texImage2D","texStorage2D"]) wrap(gl,name,old=>function(this:unknown,...args:any[]){
      const result=old.apply(this,args);ledger.requests++;
      const target=ledger.settingTarget, graph=!!target&&ledger.owned.has(target);
      const storage=name==="texStorage2D", width=storage?args[3]:args.length>=9?args[3]:args.at(-1)?.width;
      const height=storage?args[4]:args.length>=9?args[4]:args.at(-1)?.height;
      const format=args[2],type=storage?undefined:args.length>=9?args[7]:args[4];
      const bpp=format===gl.RGBA16F?8:format===gl.RGBA32F?16:format===gl.RGBA8||format===gl.SRGB8_ALPHA8?4
        :format===gl.RGBA?(type===gl.HALF_FLOAT?8:type===gl.FLOAT?16:type===gl.UNSIGNED_BYTE?4:undefined):undefined;
      const bytes=Number.isFinite(width)&&Number.isFinite(height)&&bpp?width*height*bpp*(storage&&args[1]>1?4/3:1):0;
      if(!bytes)ledger.unknownBytes++;
      ledger.requestedBytes+=bytes;if(graph){ledger.graphRequests++;ledger.graphRequestedBytes+=bytes;}
      const key=JSON.stringify([graph?"graph":"other",width,height,format,type]);
      const bucket=ledger.buckets.get(key)??{calls:0,bytes:0,graph};bucket.calls++;bucket.bytes+=bytes;ledger.buckets.set(key,bucket);
      const texture=ledger.bound.get(ledger.activeUnit);
      if(texture){const previous=ledger.textures.get(texture);if(previous){ledger.live-=previous.bytes;if(previous.graph)ledger.graphLive-=previous.bytes;}
        ledger.textures.set(texture,{bytes,graph});ledger.live+=bytes;if(graph)ledger.graphLive+=bytes;
        ledger.peak=Math.max(ledger.peak,ledger.live);ledger.graphPeak=Math.max(ledger.graphPeak,ledger.graphLive);}
      return result;
    });
    renderer.domElement.addEventListener("webglcontextlost",this.contextLost);
    this.restore.push(()=>renderer.domElement.removeEventListener("webglcontextlost",this.contextLost));
  }
  mark(target: THREE.WebGLRenderTarget) { this.owned.add(target); }
  beginWindow() { this.peak=this.live;this.graphPeak=this.graphLive; }
  snapshot() { return { scope:"issued WebGL calls since diagnostic installation; graph=transient graph attachments",generation:this.generation,
    textureCreateCalls:this.creates,storageRequests:this.requests,graphStorageRequests:this.graphRequests,deleteCalls:this.deletes,graphDeleteCalls:this.graphDeletes,
    estimatedRequestedColorBytes:this.requestedBytes,estimatedGraphRequestedColorBytes:this.graphRequestedBytes,
    estimatedLiveObservedColorBytes:this.live,peakEstimatedLiveObservedColorBytes:this.peak,estimatedLiveGraphColorBytes:this.graphLive,peakEstimatedLiveGraphColorBytes:this.graphPeak,
    unknownFormatOrSizeCalls:this.unknownBytes,actualPhysicalGpuAllocations:"NOT_VERIFIED",actualPhysicalGpuResidentBytes:"NOT_VERIFIED",
    buckets:[...this.buckets].map(([descriptor,counts])=>({descriptor,...counts})),
    note:"No driver allocation success/readback query. Delete requests may defer physical release; mip estimates exclude compression, alignment and depth/renderbuffers." }; }
  dispose() { for(const restore of this.restore.reverse())restore();this.restore.length=0;this.textures.clear(); }
}
