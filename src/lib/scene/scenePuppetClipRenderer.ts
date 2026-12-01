import * as THREE from "three";
import type { PuppetClipping } from "./scenePuppet.ts";

type Range = { start: number; count: number };
type Run = Range & { masks: number[] };

function makePlan(clip: PuppetClipping) {
  const masks: PuppetClipping["masks"] = [];
  const keys = new Map<string, number>();
  const membership = clip.groups.map((): number[] => []);
  for (const mask of clip.masks) {
    const key = JSON.stringify([mask.texture, mask.hosts]);
    let index = keys.get(key);
    if (index === undefined) {
      index = masks.length;
      keys.set(key, index);
      masks.push(mask);
    }
    for (const subject of mask.subjects) if (!membership[subject]!.includes(index)) membership[subject]!.push(index);
  }
  const runs: Run[] = [];
  for (const id of clip.drawOrder) {
    const group = clip.groups[id]!;
    const indices = membership[id]!;
    const last = runs.at(-1);
    if (last && last.start + last.count === group.start && indices.length === last.masks.length
        && indices.every((value, i) => value === last.masks[i])) last.count += group.count;
    else runs.push({ ...group, masks: indices });
  }
  return { masks, membership, runs };
}

/** MDL clipping is painted in host atlas UVs and evaluated in the current pose. */
export class PuppetClipRenderer {
  private readonly plans = new WeakMap<PuppetClipping, ReturnType<typeof makePlan>>();
  private readonly coverage = new THREE.ShaderMaterial({
    uniforms: { atlas: { value: null }, paint: { value: null }, parentMask: { value: null },
      hasParent: { value: false }, resolution: { value: new THREE.Vector2() } },
    vertexShader: `varying vec2 atlasUv;
      void main(){atlasUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader: `varying vec2 atlasUv; uniform sampler2D atlas, paint, parentMask;
      uniform bool hasParent; uniform vec2 resolution;
      void main(){
        float a=texture2D(atlas,atlasUv).a*texture2D(paint,atlasUv).r;
        if(hasParent) a*=texture2D(parentMask,gl_FragCoord.xy/resolution).a;
        gl_FragColor=vec4(1.0,1.0,1.0,a);
      }`,
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  });
  private readonly combine = new THREE.ShaderMaterial({
    uniforms: { source: { value: null }, mask: { value: null } },
    vertexShader: "varying vec2 pixelUv; void main(){pixelUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}",
    fragmentShader: "varying vec2 pixelUv; uniform sampler2D source,mask; void main(){gl_FragColor=texture2D(source,pixelUv)*texture2D(mask,pixelUv).a;}",
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.combine);
  private readonly screen = new THREE.Scene();
  private readonly screenCamera = new THREE.Camera();
  private readonly masks: THREE.WebGLRenderTarget[] = [];
  private subject?: THREE.WebGLRenderTarget;

  constructor() { this.quad.frustumCulled = false; this.screen.add(this.quad); }

  draw(renderer: THREE.WebGLRenderer, mesh: THREE.Mesh, camera: THREE.Camera, target: THREE.WebGLRenderTarget,
       baseAtlas: THREE.Texture, resolveMask: (path: string) => THREE.Texture | undefined, drawMesh: (camera: THREE.Camera) => void) {
    const clip: PuppetClipping | undefined = mesh.geometry.userData.puppetClipping;
    if (!clip || Array.isArray(mesh.material)) { drawMesh(camera); return; }
    let plan = this.plans.get(clip);
    if (!plan) { plan = makePlan(clip); this.plans.set(clip, plan); }
    const { masks, membership, runs } = plan;
    const { geometry, material } = mesh;
    const { start, count } = geometry.drawRange;
    const previousTarget = renderer.getRenderTarget();
    const color = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    const blend = material.blending;
    const rendered = new Map<string, THREE.Texture | undefined>();
    let used = 0;
    const allocateMask = () => {
      const slot = used++;
      const rt = this.masks[slot] ??= new THREE.WebGLRenderTarget(target.width, target.height, { depthBuffer: false });
      rt.setSize(target.width, target.height);
      return rt;
    };
    const clear = (rt: THREE.WebGLRenderTarget) => {
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0, 0);
      renderer.clear(true, false, false);
    };
    const combine = (a: THREE.Texture, b: THREE.Texture, rt: THREE.WebGLRenderTarget, blending: THREE.Blending) => {
      this.combine.uniforms.source!.value = a;
      this.combine.uniforms.mask!.value = b;
      this.combine.blending = blending === THREE.NoBlending ? THREE.NoBlending : THREE.CustomBlending;
      this.combine.blendDst = blending === THREE.AdditiveBlending ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
      renderer.setRenderTarget(rt);
      renderer.render(this.screen, this.screenCamera);
    };
    const getMask = (ids: number[]): THREE.Texture | undefined => {
      if (!ids.length) return;
      const key = ids.join(",");
      if (rendered.has(key)) return rendered.get(key);
      let result: THREE.Texture | undefined;
      if (ids.length > 1) {
        for (const id of ids) {
          const texture = getMask([id]);
          if (!texture) continue;
          if (!result) { result = texture; continue; }
          const rt = allocateMask();
          combine(result, texture, rt, THREE.NoBlending);
          result = rt.texture;
        }
      } else {
        const mask = masks[ids[0]!]!;
        const paint = resolveMask(mask.texture);
        if (paint) {
          const rt = allocateMask();
          clear(rt);
          for (const host of mask.hosts) {
            const parent = getMask(membership[host]!);
            const u = this.coverage.uniforms;
            u.atlas!.value = baseAtlas;
            u.paint!.value = paint;
            u.parentMask!.value = parent ?? null;
            u.hasParent!.value = !!parent;
            u.resolution!.value.set(target.width, target.height);
            mesh.material = this.coverage;
            this.coverage.uniformsNeedUpdate = true;
            const group = clip.groups[host]!;
            geometry.setDrawRange(group.start, group.count);
            renderer.setRenderTarget(rt);
            drawMesh(camera);
          }
          result = rt.texture;
        }
      }
      rendered.set(key, result);
      return result;
    };
    try {
      renderer.autoClear = false;
      for (const run of runs) {
        const mask = getMask(run.masks);
        mesh.material = material;
        geometry.setDrawRange(run.start, run.count);
        if (!mask) {
          material.blending = blend;
          renderer.setRenderTarget(target);
          drawMesh(camera);
          continue;
        }
        if (this.subject && this.subject.texture.type !== target.texture.type) { this.subject.dispose(); this.subject = undefined; }
        this.subject ??= new THREE.WebGLRenderTarget(target.width, target.height, { type: target.texture.type, depthBuffer: false });
        this.subject.setSize(target.width, target.height);
        clear(this.subject);
        material.blending = THREE.NormalBlending;
        drawMesh(camera);
        combine(this.subject.texture, mask, target, blend);
      }
    } finally {
      material.blending = blend;
      mesh.material = material;
      geometry.setDrawRange(start, count);
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(color, alpha);
      renderer.autoClear = autoClear;
    }
  }

  dispose() {
    this.coverage.dispose();
    this.combine.dispose();
    this.quad.geometry.dispose();
    this.subject?.dispose();
    for (const rt of this.masks) rt.dispose();
  }
}
