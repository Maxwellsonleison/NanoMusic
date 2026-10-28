import assert from "node:assert/strict";
import test from "node:test";
import { SceneFrameBudget } from "../src/lib/scene/sceneFrameBudget.ts";

test("sustained heavy submissions reduce budget, isolated stalls do not", () => {
  const budget = new SceneFrameBudget();
  budget.observe(16.7, 3, 60);
  budget.observe(100, 70, 60);
  for (let i = 0; i < 30; i++) budget.observe(16.7, 3, 60);
  assert.equal(budget.limit(60), 60);
  for (let i = 0; i < 9; i++) budget.observe(50, 30, 60);
  assert.equal(budget.limit(60), 30);
  for (let i = 0; i < 9; i++) budget.observe(60, 40, 60);
  assert.equal(budget.limit(60), 20);
  for (let i = 0; i < 9; i++) budget.observe(70, 45, 60);
  assert.equal(budget.limit(60), 15);
});

test("pause policy and long sleep never cause a permanent workload reduction", () => {
  const budget = new SceneFrameBudget();
  for (let i = 0; i < 30; i++) budget.observe(66.7, 4, 15);
  assert.equal(budget.limit(60), 60);
  for (let i = 0; i < 30; i++) budget.observe(2000, 4, 60);
  assert.equal(budget.limit(60), 60);
  budget.observe(NaN, Infinity, 60);
  assert.equal(budget.limit(60), 60);
});

test("recovery requires sustained spare capacity and a new scene resets it", () => {
  const budget = new SceneFrameBudget();
  for (let i = 0; i < 20; i++) budget.observe(60, 30, 60);
  assert.equal(budget.limit(60), 20);
  for (let i = 0; i < 100; i++) budget.observe(50, 2, 60);
  assert.equal(budget.limit(60), 20);
  for (let i = 0; i < 141; i++) budget.observe(50, 2, 60);
  assert.equal(budget.limit(60), 30);
  assert.equal(budget.limit(15), 15);
  budget.reset(); assert.equal(budget.limit(60), 60);
});


test("near-budget frames retain 30fps while real submission backlog still reduces it", () => {
  const budget = new SceneFrameBudget();
  for (let i = 0; i < 600; i++) budget.observe(33.4, 32, 30);
  assert.equal(budget.limit(30), 30, "full utilization with intact cadence is not overload");
  for (let i = 0; i < 30; i++) budget.observe(i % 10 === 0 ? 50 : 33.4, 8, 30);
  assert.equal(budget.limit(30), 30, "isolated presentation delays do not imply sustained overload");
  for (let i = 0; i < 9; i++) budget.observe(50, 8, 30);
  assert.equal(budget.limit(30), 20, "sustained GPU/presentation backlog retains protection even with cheap CPU submission");
});

test("Android saturation preserves its legacy 30fps ceiling rather than reducing visible baseline work", () => {
  const budget=new SceneFrameBudget(30);
  for(let i=0;i<20;i++)budget.observe(50,25,60);
  assert.equal(budget.limit(60),30);
  for(let i=0;i<600;i++)budget.observe(150,80,60);
  assert.equal(budget.limit(60),30,"GPU saturation must never introduce 20/15fps Android tiers");
  assert.equal(budget.limit(5),5,"explicit Reduce Motion still takes precedence");
});
test("Android only promotes sustained spare capacity; native cadence and rendering remain separate", () => {
  const budget=new SceneFrameBudget(30);
  for(let i=0;i<12;i++)budget.observe(50,25,60);
  assert.equal(budget.limit(60),30);
  for(let i=0;i<120;i++)budget.observe(33.3,5,60);
  assert.equal(budget.limit(60),30);
  for(let i=0;i<130 && budget.limit(60)===30;i++)budget.observe(33.3,5,60);
  assert.equal(budget.limit(60),60);
  for(let i=0;i<600;i++)budget.observe(16.7,5,60);
  assert.equal(budget.limit(60),60);
});
