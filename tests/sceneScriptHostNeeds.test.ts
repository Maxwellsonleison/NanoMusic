import test from'node:test';import assert from'node:assert/strict';import{compileBoundedScriptModule}from'../src/lib/scene/sceneScriptVm.ts';import{scriptNeedsSceneLayers}from'../src/lib/scene/sceneScriptCore.ts';
test('compiled dependency inspection includes init and implicit visibility stores',()=>{
 const simple=compileBoundedScriptModule('export function update(value) { return value + engine.frametime; }').module;assert(simple);assert.equal(scriptNeedsSceneLayers(simple),false);
 const stored=compileBoundedScriptModule('let layer=null;export function init(value) { layer=thisScene.getLayer("A");return value; }export function update(value) { return layer.visible; }').module;assert(stored);assert.equal(scriptNeedsSceneLayers(stored),true);
 const write=compileBoundedScriptModule('export function update(value) { thisScene.getLayer("A").visible=false;return value; }',{allowSceneLayerVisibilityWrites:true}).module;assert(write);assert.equal(scriptNeedsSceneLayers(write),true);
});
