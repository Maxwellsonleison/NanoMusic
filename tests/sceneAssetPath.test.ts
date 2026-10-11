import assert from "node:assert/strict";
import test from "node:test";
import { sceneCacheAssetPath } from "../src/lib/scene/sceneAssetPath.ts";

test("Mac cached textures keep POSIX paths including spaces, case and Unicode", () => {
  assert.equal(sceneCacheAssetPath("/Users/test/场景 缓存/hash", "converted/TEX/embedded.png"), "/Users/test/场景 缓存/hash/converted/TEX/embedded.png");
  assert.equal(sceneCacheAssetPath("/cache/hash/", "fonts\\Author Font.ttf"), "/cache/hash/fonts/Author Font.ttf");
});

test("Mac engine shader and font absolute paths are not joined to the scene cache", () => {
  assert.equal(sceneCacheAssetPath("/cache/hash", "/engine assets/shaders/effects/blur.vert"), "/engine assets/shaders/effects/blur.vert");
});

test("Windows relative, drive and UNC assets preserve their previous path contract", () => {
  assert.equal(sceneCacheAssetPath("C:\\Cache\\hash", "converted/texture/display.png"), "C:\\Cache\\hash\\converted\\texture\\display.png");
  assert.equal(sceneCacheAssetPath("C:\\Cache\\hash", "D:/WPE/fonts/Author.ttf"), "D:/WPE/fonts/Author.ttf");
  assert.equal(sceneCacheAssetPath("C:\\Cache\\hash", "\\\\server\\assets\\shader.frag"), "\\\\server\\assets\\shader.frag");
});
