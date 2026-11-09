import assert from "node:assert/strict";
import test from "node:test";
import { unsupportedSceneModelLayers } from "../src/lib/scene/sceneModelSupport.ts";

test("standalone 3D model layers cannot be mistaken for supported image Puppets", () => {
  assert.deepEqual(unsupportedSceneModelLayers({ objects: [
    { model: "models/Earth/Earth.mdl" }, { model: "models/Clouds.mdl" },
    { image: "models/hair.json", puppetPath: "models/hair_puppet.mdl" },
    { text: "Clock" }, { model: "" }, null,
  ] }), ["models/Earth/Earth.mdl", "models/Clouds.mdl"]);
  for (const value of [undefined, null, {}, { objects: {} }]) assert.deepEqual(unsupportedSceneModelLayers(value), []);
});
