import test from "node:test";
import assert from "node:assert/strict";
import { SceneModelScripts } from "../src/lib/scene/sceneModelScripts.ts";
import type { RuntimeProperty } from "../src/lib/scene/sceneIr.ts";

test("model WASM executes authored loops and shared motion with degree conversion",async()=>{
  const source="export function update(value){ let sum=0; for(let i=0;i<6;i++)sum+=i; shared.x=(shared.x||0)+sum*engine.frametime; return new Vec3(shared.x,0,90); }";
  const property:RuntimeProperty<number[]>={kind:'script',defaultValue:[0,0,0],scriptRef:source};
  const vm=new SceneModelScripts([{id:1,name:'Model',angles:{script:source,value:'0 0 0'}}]);
  try {vm.register('1',['angles'],property);await vm.initialize([1920,1080],{});vm.advance(1,.1,{}, {},{});assert.ok(Math.abs(property.defaultValue[0]!-1.5*Math.PI/180)<1e-8);assert.equal(property.defaultValue[2],Math.PI/2);assert.deepEqual(vm.property('1','angles',[]),property.defaultValue);assert.equal(vm.health().status,'healthy');}
  finally {vm.dispose();}
});

test("model WASM has no browser or native capabilities even through Function",async()=>{
  const source="export function update(){return Function('return typeof window+typeof document+typeof fetch+typeof process+typeof __TAURI_INTERNALS__')();}";
  const property:RuntimeProperty<string>={kind:'script',defaultValue:'',scriptRef:source};const vm=new SceneModelScripts([{id:1}]);
  try {vm.register('1',['text'],property);await vm.initialize([1,1],{});vm.advance(0,0,{}, {},{});assert.equal(property.defaultValue,'undefined'.repeat(5));}finally{vm.dispose();}
});

test("model WASM interrupts unbounded source and rejects nonfinite geometry mutations",async()=>{
  for(const source of ["export function update(){while(true){}}", "export function update(){thisLayer.origin=new Vec3(Infinity,0,0);return 1;}"]){
    const vm=new SceneModelScripts([{id:1}]);const property:RuntimeProperty<number>={kind:'script',defaultValue:1,scriptRef:source};
    try {vm.register('1',['alpha'],property);await vm.initialize([1,1],{});assert.throws(()=>vm.advance(0,.01,{}, {},{}),/interrupted|Nonfinite|Model script fault/);}finally{vm.dispose();}
  }
});

test("model WASM updates linked properties and actual dynamic image poses",async()=>{
  const source="export var scriptProperties=createScriptProperties().addSlider({name:'speed',value:1}).finish(); export function update(value){if(!shared.layer) shared.layer=thisScene.createLayer({image:'models/ta.json',origin:new Vec3(),alpha:1,visible:true});shared.layer.origin=new Vec3(scriptProperties.speed,engine.runtime,0);return value;}";
  const vm=new SceneModelScripts([{id:1,alpha:{script:source,scriptproperties:{speed:{user:'speed',value:1}},value:1}}]);
  try{await vm.initialize([1,1],{speed:2});vm.advance(3,.01,{}, {},{speed:2});assert.deepEqual(vm.dynamicLayers[0]!.origin,[2,3,0]);vm.advance(4,.01,{}, {},{speed:5});assert.deepEqual(vm.dynamicLayers[0]!.origin,[5,4,0]);assert.equal(vm.dynamicLayers.length,1);}finally{vm.dispose();}
});

test("model scalar scale results retain the authored vector type and pointer handlers update shared state",async()=>{
  const source="export function cursorDown(){shared.down=true} export function cursorUp(){shared.down=false} export function update(){return shared.down?3:2}";
  const property:RuntimeProperty<number[]>={kind:'script',defaultValue:[1,1,1],scriptRef:source};const vm=new SceneModelScripts([{id:1}]);
  try{vm.register('1',['scale'],property);await vm.initialize([1,1],{});vm.advance(0,0,{}, {},{});assert.deepEqual(property.defaultValue,[2,2,2]);assert(vm.hasHandler('1',['cursorDown']));vm.input('1','cursorDown');vm.advance(0,0,{}, {},{});assert.deepEqual(property.defaultValue,[3,3,3]);vm.input(undefined,'cursorUp');vm.advance(0,0,{}, {},{});assert.deepEqual(property.defaultValue,[2,2,2]);}finally{vm.dispose();}
});

test("binary trail output still rejects nonfinite and oversized vectors",async()=>{
  for(const value of ['Infinity','NaN','1e20']){
    const vm=new SceneModelScripts([{id:1}]);
    const source=`export function update(value){if(!shared.trail)shared.trail=thisScene.createLayer({image:'models/ta.json'});shared.trail.origin.x=${value};return value;}`;
    const property:RuntimeProperty<number>={kind:'script',defaultValue:1,scriptRef:source};
    try{vm.register('1',['alpha'],property);await vm.initialize([1,1],{});assert.throws(()=>vm.advance(1,.01,{}, {},{}),/Invalid dynamic layer mutation/);}finally{vm.dispose();}
  }
});

test("model capture rewind restores module state, clock, random stream and dynamic layers", async () => {
  const epoch = Date.UTC(2024, 0, 2, 4);
  const source = `
    let updates = 0;
    const initializedAt = new Date().getTime();
    export function update() {
      shared.updates = ++updates;
      shared.wallClock = Date.now();
      shared.initializedAt = initializedAt;
      shared.explicitDate = new Date(123).getTime();
      shared.dateMatches = Date() === new Date().toString() ? 1 : 0;
      shared.random = Math.random();
      thisScene.createLayer({image: 'models/ta.json', origin: new Vec3(updates, 0, 0)});
      return updates;
    }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const vm = new SceneModelScripts([{ id: 1 }]);
  try {
    vm.register("1", ["alpha"], property);
    await vm.initialize([1, 1], {});
    vm.rewind({}, epoch);
    vm.advance(0, 0, {}, {}, {}, new Date(epoch));
    const first = vm.snapshot().shared;
    assert.equal(first.wallClock, epoch);
    assert.equal(first.initializedAt, epoch);
    assert.equal(first.explicitDate, 123);
    assert.equal(first.dateMatches, 1);
    vm.advance(1, 0.1, {}, {}, {}, new Date(epoch + 1000));
    assert.equal(vm.snapshot().shared.wallClock, epoch + 1000);
    assert.notEqual(vm.snapshot().shared.random, first.random);
    assert.equal(vm.dynamicLayers.length, 2);
    vm.rewind({}, epoch);
    assert.equal(vm.dynamicLayers.length, 0);
    assert.equal(property.defaultValue, 0);
    vm.advance(0, 0, {}, {}, {}, new Date(epoch));
    assert.deepEqual(vm.snapshot().shared, first);
    assert.deepEqual(vm.dynamicLayers.map(layer => layer.origin), [[1, 0, 0]]);
    assert.equal(vm.bindingCount, 1);
  } finally {
    vm.dispose();
  }
});
