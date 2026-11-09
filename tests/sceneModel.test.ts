import assert from "node:assert/strict";
import test from "node:test";
import { parseSceneModel } from "../src/lib/scene/sceneModel.ts";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";
import { SceneScriptCoreRuntime } from "../src/lib/scene/sceneScriptCore.ts";
import { scanSceneScriptInventory } from "../src/lib/scene/sceneScriptInventory.ts";
import type { RuntimeProperty } from "../src/lib/scene/sceneIr.ts";
import type { SceneAudioFrame } from "../src/lib/scene/sceneAudioBridge.ts";
function model(version: "MDLV0016" | "MDLV0023" = "MDLV0023", wide = false) {
  const count = wide ? 65538 : 3, name = new TextEncoder().encode("materials/models/test.json\0");
  const header = 21 + name.length + 4 + (version === "MDLV0023" ? 24 : 0), vertices = header + 8, indexOffset = vertices + count * 48;
  const buffer = new ArrayBuffer(indexOffset + 4 + (wide ? 12 : 6) + (version === "MDLV0023" ? 7 : 1)), bytes = new Uint8Array(buffer), view = new DataView(buffer);
  bytes.set(new TextEncoder().encode(version + "\0")); [15, 1, 1].forEach((v, i) => view.setUint32(9 + i * 4, v, true)); bytes.set(name, 21);
  view.setUint32(21 + name.length, Number(wide), true); view.setUint32(header, 15, true); view.setUint32(header + 4, count * 48, true);
  for (let i = 0; i < count; i++) { const values = [i, i % 2, 0, 0, 0, 1, 1, 0, 0, -1, .25, .75]; values.forEach((v, j) => view.setFloat32(vertices + i * 48 + j * 4, v, true)); }
  view.setUint32(indexOffset, wide ? 12 : 6, true); [0, 1, count - 1].forEach((v, i) => wide ? view.setUint32(indexOffset + 4 + i * 4, v, true) : view.setUint16(indexOffset + 4 + i * 2, v, true));
  return { buffer, vertices, header, indexOffset };
}
for (const version of ["MDLV0016", "MDLV0023"] as const) test(`${version} standalone geometry retains coordinates, normals, signed tangents and UVs`, () => {
  const m = parseSceneModel(model(version).buffer);
  assert.equal(m.version, version); assert.equal(m.material, "materials/models/test.json");
  assert.deepEqual([...m.positions], [0, 0, 0, 1, 1, 0, 2, 0, 0]); assert.deepEqual([...m.indices], [0, 1, 2]);
  assert.deepEqual([...m.tangents].slice(0, 4), [1, 0, 0, -1]); assert.deepEqual([...m.normals].slice(0, 3), [0, 0, 1]); assert.deepEqual([...m.uvs].slice(0, 2), [.25, .75]);
});
test("32-bit geometry preserves references above 65535", () => { const m = parseSceneModel(model("MDLV0023", true).buffer); assert(m.indices instanceof Uint32Array); assert.equal(m.indices[2], 65537); assert.equal(m.positions[m.indices[2]! * 3], 65537); });
test("reject malformed profiles, unsafe material paths, nonfinite attributes and out-of-bounds indices", () => {
  for (const mutate of [(v: ReturnType<typeof model>) => new DataView(v.buffer).setUint32(17, 2, true), (v: ReturnType<typeof model>) => new DataView(v.buffer).setUint32(v.header + 4, 0xfffffff0, true), (v: ReturnType<typeof model>) => new DataView(v.buffer).setFloat32(v.vertices, NaN, true), (v: ReturnType<typeof model>) => new DataView(v.buffer).setUint16(v.indexOffset + 4, 99, true), (v: ReturnType<typeof model>) => new Uint8Array(v.buffer).set(new TextEncoder().encode("../outside.json\0"), 21)]) { const v = model(); mutate(v); assert.throws(() => parseSceneModel(v.buffer), /Scene MDL/); }
});
test("standalone models are opt-in and get an explicit graph draw and authored camera", () => {
  const source = { general: { fov: 50 }, camera: { eye: "0 0 6", center: "0 0 0" }, objects: [{ id: 7, model: "models/test.mdl", origin: "1 2 3" }, { id: 9, camera: "default", origin: "0 0 8", fov: 45 }] };
  assert.equal(parseSceneIr(source).nodes[0]!.kind, "unsupported");
  const ir = parseSceneIr(source, undefined, {}, {}, { standaloneModels: true }); assert.equal(ir.nodes[0]!.kind, "model"); assert(ir.modelScene?.full3D); assert.deepEqual(ir.modelScene.eye, [0, 0, 6]); assert.equal(ir.modelScene.cameras[0]!.id, "9");
  const graph = compileRenderGraph(ir); assert(graph.passes.some(p => p.kind === "model-layer" && p.nodeId === "7")); assert(!graph.passes.some(p => p.nodeId === "7" && p.kind === "unsupported"));
});
test("model degree conversion is scoped and reset across scene switches", () => {
  const source = "export function update(value) { value.y = 90; return value; }";
  const inventory = scanSceneScriptInventory({ objects: [{ id: 1, angles: { value: "0 0 0", script: source } }] });
  const core = new SceneScriptCoreRuntime(); const audio: SceneAudioFrame = { left: new Float32Array(64), right: new Float32Array(64), bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0, energy: 0, beat: 0 };
  for (const enabled of [true, false]) { core.reset(inventory); if (enabled) core.useDegreeAngles(["1"]); const p: RuntimeProperty<[number, number, number]> = { kind: "script", defaultValue: [0, 0, 0], scriptRef: source }; assert.equal(core.register("1", ["angles"], p)?.status, "mapped"); core.advance(0, new Date(0), audio, 1); assert(Math.abs(p.defaultValue[1] - (enabled ? Math.PI / 2 : 90)) < 1e-6); }
});

test("model virtual-image samplers are explicit live graph dependencies even for hidden image layers", () => {
  const ir = parseSceneIr({objects:[{id:7,model:"models/test.mdl"},{id:8,text:"Authored image",size:"100 100",visible:false}]},undefined,{}, {},{standaloneModels:true});
  const node=ir.nodes.find(node=>node.id==='7');assert.equal(node?.kind,'model');if(node?.kind!=='model')return;
  node.materials=[{path:'materials/model.json',blendMode:'normal',spriteSheet:false,textures:[{path:'materials/_rt_imageLayerComposite_8_a.tex',slot:'pass0[0]'}],shaders:[],referencedByNodes:['7']}];
  const graph=compileRenderGraph(ir),pass=graph.passes.find(pass=>pass.kind==='model-layer');
  const input=pass?.samplers[0]?.resourceId;assert(input);assert(pass.inputs.includes(input));assert(graph.resources.some(resource=>resource.id===input));
});
