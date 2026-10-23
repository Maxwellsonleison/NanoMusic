import * as THREE from "three";
import { ResourceGraphBackend } from "../lib/scene/sceneGraphBackend.ts";
import { SceneFrameCommitClock } from "../lib/scene/sceneFrameCommit.ts";
import { SceneRenderExecutor } from "../lib/scene/sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "../lib/scene/sceneRenderGraph.ts";

/** Real GPU regression, imported only by the development regression runner. */
export function runSceneFrameCommitRegression(designSpaceLayerProjection = false) {
  const canvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false });
  renderer.setSize(32, 32, false);
  const clock = new SceneFrameCommitClock();
  clock.commit(0);
  const targets = new Set<THREE.WebGLRenderTarget>();
  const backend = new ResourceGraphBackend({
    renderer, designSize: () => [96, 96], sceneTimeSeconds: () => 0, designSpaceLayerProjection,
    sceneFrameCommit: () => clock.snapshot,
    nodeState: () => undefined, nodeTexture: () => undefined,
    userPropertyValues: () => ({}), artifactUrl: () => undefined, registerTexture: () => {},
    registerTarget: target => { targets.add(target); target.addEventListener("dispose", () => targets.delete(target)); },
  });
  const resource = (id: string, kind: RenderResourceIR["kind"], extra = {}): RenderResourceIR => ({
    id, kind, width: 96, height: 96, colorSpace: "linear", alphaMode: "straight", format: "rgba8888", ...extra,
  });
  const pass = (id: string, kind: RenderPassIR["kind"], inputs: string[], output: string, constants = {}): RenderPassIR => ({
    id, kind, inputs, output, constants, supported: true, samplers: [], combos: {},
    executionMode: "command", blend: "disabled", clear: [0, 0, 0, 0],
    colorSpace: "linear", alphaMode: "straight", diagnosticIds: [],
  });
  const uniqueWrite = pass("unique-write", "solid-color", [], "effect:write", { color: [.2, .4, .6, 1] });
  const sceneWrite = pass("scene-write", "solid-color", [], "scene:color:0", { color: [.6, .4, .2, 1] });
  const graph: RenderGraphIR = {
    schemaVersion: 2, diagnostics: [], resources: [
      resource("frame:history", "external-texture"),
      resource("effect:history", "external-texture", { persistenceKey: "feedback", historyInitial: "transparent" }),
      resource("probe:scene", "temporary"), resource("probe:effect", "temporary"),
      resource("effect:write", "target", { persistenceKey: "feedback", historyInitial: "transparent" }),
      resource("scene:color:0", "scene-output"),
    ],
    passes: [
      pass("read-scene", "copy", ["frame:history"], "probe:scene"),
      pass("read-effect", "copy", ["effect:history"], "probe:effect"), uniqueWrite, sceneWrite,
    ],
    coverage: { visibleImageNodes: 0, graphVisibleNodes: 0, visibleNodeCoverage: 1, estimatedVisibleArea: 0,
      graphArea: 0, estimatedAreaCoverage: 1, isolatedPrimaryLayers: 0, bypassedOptionalEffects: 0 },
  };
  const executor = new SceneRenderExecutor();
  const diagnostics = executor.prepare(graph);
  if (diagnostics.length) throw Error(JSON.stringify(diagnostics));
  backend.prepare(executor, graph);
  backend.recordPassDumps = true;
  const final = new THREE.WebGLRenderTarget(32, 32);
  // Deliberate renderer-only diagnostic override. Authored inputs are frozen
  // by the evaluator, so changing raw constants alone no longer exercises a
  // diagnostic redraw that really overwrites the current GPU output.
  let diagnosticColors: Map<string, number[]> | undefined;
  const diagnosticBackend = backend as unknown as { evaluateConstant(pass: RenderPassIR, name: string, fallback: unknown): unknown };
  const evaluateConstant = diagnosticBackend.evaluateConstant;
  diagnosticBackend.evaluateConstant = function(pass, name, fallback) {
    return name === "color" && diagnosticColors?.has(pass.id) ? diagnosticColors.get(pass.id) : evaluateConstant.call(this, pass, name, fallback);
  };
  const checks: Array<{ name: string; pixels: number[] }> = [];
  const render = () => {
    backend.renderFrame(final);
    return new Map(backend.readDebugTargets().map(dump => [dump.resourceId, Array.from(dump.pixels.slice(0, 4))]));
  };
  const check = (name: string, pixels: number[] | undefined, expected: number[]) => {
    if (!pixels || pixels.some((value, index) => Math.abs(value - expected[index]!) > 1)) {
      throw Error(`${name}: ${JSON.stringify(pixels)} expected ${JSON.stringify(expected)}`);
    }
    checks.push({ name, pixels });
  };
  const expectHistory = (name: string, evidence: ReturnType<typeof render>, effect: number[], scene: number[]) => {
    check(`${name}:effect`, evidence.get("probe:effect"), effect);
    check(`${name}:scene`, evidence.get("probe:scene"), scene);
  };
  try {
    expectHistory("initial-transparent", render(), [0, 0, 0, 0], [0, 0, 0, 0]);
    uniqueWrite.constants.color = [1, 0, 0, 1];
    sceneWrite.constants.color = [0, 1, 0, 1];
    expectHistory("redraw-does-not-advance", render(), [0, 0, 0, 0], [0, 0, 0, 0]);
    clock.commit(1); // Host shader clock deliberately stays zero.
    uniqueWrite.constants.color = [.4, .6, .8, 1];
    sceneWrite.constants.color = [.8, .6, .4, 1];
    expectHistory("commit-retains-original-output", render(), [51, 102, 153, 255], [153, 102, 51, 255]);

    backend.releasePresentationTargets();
    final.setSize(64, 64);
    expectHistory("resize-resamples-without-advancing", render(), [51, 102, 153, 255], [153, 102, 51, 255]);
    const allocatedTargets = targets.size;
    for (let repeat = 0; repeat < 20; repeat++) backend.renderFrame(final);
    check("repeated-draw-buffer-count-stays-bounded", [Number(targets.size === allocatedTargets)], [1]);

    clock.commit(1); // A new input revision of the same temporal step.
    uniqueWrite.constants.color = [1, 0, 1, 1];
    sceneWrite.constants.color = [1, 1, 0, 1];
    const priorAutoClear = renderer.autoClear, priorTarget = renderer.getRenderTarget();
    const priorClearColor = renderer.getClearColor(new THREE.Color()).clone(), priorClearAlpha = renderer.getClearAlpha();
    const original = renderer.render;
    let injected = false;
    renderer.render = function (scene, camera) {
      const material = (scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
      if (material.uniforms.uColor?.value.y === 1 && !injected) {
        injected = true;
        throw Error("injected-frame-failure");
      }
      return original.call(this, scene, camera);
    };
    let failed = false;
    try { render(); } catch (error) { failed = error instanceof Error && error.message === "injected-frame-failure"; }
    finally { renderer.render = original; }
    if (!failed || !injected) throw Error("Failure path did not execute");
    check("failed-frame-restores-renderer-state", [Number(renderer.autoClear === priorAutoClear), Number(renderer.getRenderTarget() === priorTarget),
      Number(renderer.getClearColor(new THREE.Color()).equals(priorClearColor)), Number(renderer.getClearAlpha() === priorClearAlpha)], [1, 1, 1, 1]);
    clock.commit(2);
    uniqueWrite.constants.color = [.3, .3, .3, 1];
    sceneWrite.constants.color = [.5, .5, .5, 1];
    expectHistory("failed-frame-cannot-poison-history", render(), [102, 153, 204, 255], [204, 153, 102, 255]);

    // Accept a successful input revision, then redraw it with diagnostic data.
    clock.commit(2);
    uniqueWrite.constants.color = [.7, .7, .7, 1];
    sceneWrite.constants.color = [.9, .9, .9, 1];
    render();
    uniqueWrite.constants.color = [0, 0, 0, 1];
    sceneWrite.constants.color = [0, 0, 0, 1];
    diagnosticColors = new Map([[uniqueWrite.id, [0, 0, 0, 1]], [sceneWrite.id, [0, 0, 0, 1]]]);
    const diagnostic = render();
    check("diagnostic-redraw-actually-overwrites-effect", diagnostic.get("effect:write"), [0, 0, 0, 255]);
    check("diagnostic-redraw-actually-overwrites-scene", diagnostic.get("scene:color:0"), [0, 0, 0, 255]);
    diagnosticColors = undefined;
    clock.commit(3);
    expectHistory("successful-revision-replaces-canonical-output", render(), [179, 179, 179, 255], [230, 230, 230, 255]);
    clock.reset(); clock.commit(3);
    expectHistory("epoch-reset-at-identical-time", render(), [0, 0, 0, 0], [0, 0, 0, 0]);
    if (renderer.getContext().getError() !== 0) throw Error("WebGL error after temporal resource regression");
    const gl = renderer.getContext();
    return { status: "passed", profile: designSpaceLayerProjection ? "design-space-copy" : "original-copy",
      environment: { userAgent: navigator.userAgent, version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(gl.RENDERER) },
      scope: "real WebGL resource-graph temporal pixel regression", checks };
  } finally {
    backend.dispose();
    for (const target of targets) target.dispose();
    final.dispose(); renderer.dispose();
  }
}
