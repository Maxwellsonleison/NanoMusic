import assert from "node:assert/strict";
import test from "node:test";
import { evaluateProperty, sharedColorAngles } from "../src/lib/scene/sceneIr.ts";
import { embeddedSpineLayers } from "../src/lib/scene/sceneSpine.ts";

test("embedded Spine data builds a moving weighted mesh without evaluating the surrounding script", () => {
  const rig = {
    bones: [{ name: "root" }, { name: "child", parent: "root", x: 2 }],
    slots: [{ name: "body", bone: "root", attachment: "part" }],
    skins: [{ attachments: { body: { part: {
      type: "mesh", uvs: [0, 0, 1, 0, 1, 1], triangles: [0, 1, 2],
      vertices: [2, 0, 0, 0, 0.5, 1, 0, 0, 0.5, 1, 1, 2, 0, 1, 1, 1, 2, -1, 1],
    } } } }],
    animations: { idle: { bones: { child: { translate: [{}, { time: 1, x: 4 }] } } } },
  };
  const script = [
    "throw Error('must not execute'); new spine.SkeletonJson(loader);",
    "var U=2/1; (v[i+1]-1)*U;",
    'const clips=["idle"];',
    'const pages=[{"tag":"hero","w":128,"h":64}];',
    'const atlas={"part":[0,64,32,0,0,0.5,0.5]};',
    "const rig=" + JSON.stringify(rig) + ";",
  ].join("\n");
  const path = "materials/hero.tex";
  const parse = (source: string) => embeddedSpineLayers(source, "anchor", [100, 50, 0], 2, new Map([[path, { path }]]));
  const [layer] = parse(script);
  assert.equal(layer.textureId, path);
  const batch = layer.spineBatch!;
  assert.deepEqual(batch.uv, [0, 1, 0.5, 1, 0.5, 0.5]);
  assert.deepEqual(batch.indices, [0, 2, 1]);
  const positions = new Float32Array(9);
  batch.update(0, positions);
  assert.deepEqual([...positions], [2, -2, 0, 8, -2, 0, 8, -4, 0]);
  batch.update(0.5, positions);
  assert.equal(positions[0], 4);
  batch.update(0, positions);
  assert.equal(positions[0], 2);
  assert.deepEqual(parse(script.replace("hero", "absent")), []);
  assert.deepEqual(parse(script.replace("[0,1,2]", "[0,1,9]")), []);
  assert.deepEqual(parse(script.replace("const rig=", "const rig=load()")), []);
});

test("shared RGB values survive an unsupported WEColor controller and honour property changes", () => {
  const script = `import * as WEColor from 'WEColor';
    const color = userProperties.logo.toString().split(' ');
    thisLayer.angles = new Vec3(logo.x, logo.y, logo.z);`;
  const property = sharedColorAngles({ script }, { logo: "1 0 1" });
  assert.ok(property);
  assert.deepEqual(evaluateProperty(property), [1, 0, 1]);
  assert.deepEqual(evaluateProperty(property, 0, { logo: "0 1 1" }), [0, 1, 1]);
  assert.equal(sharedColorAngles({ script: script.replace("angles", "origin") }, { logo: "1 0 1" }), undefined);
});
