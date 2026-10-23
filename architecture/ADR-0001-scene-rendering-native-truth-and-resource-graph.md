# ADR-0001: Wallpaper Engine Native truth and one Resource Graph backend

- Status: accepted for migration; visual equivalence and Legacy deletion remain gated
- Date: 2026-08-28
- Scope: Wallpaper Engine Scene rendering only

## Decision

Wallpaper Engine Native is the only correctness oracle. NanoMusic's `resource-graph` is the target and eventual sole production Scene renderer. `legacy-node-pipeline` is frozen: it may receive migration-only decoupling or diagnostics, but no new rendering capability. A Graph pass may report an explicit unsupported/atomic failure/fallback; it must never execute one node or effect through legacy as an implicit fallback.

The intended ownership is:

```text
scene / MDL / MDAT / material
  -> Scene IR
  -> Frame Evaluator (the only consumer of time and host input)
  -> immutable Frame State
  -> Render Graph Compiler + Resource Graph Executor
  -> FinalComposite / present
```

Only the Frame Evaluator may consume scene time, delta, civil clock, cursor, audio, user properties, event input, and random state. A logical frame is evaluated at most once. Rendering, presentation, screenshots, pass dumps, resize, pause, and backend selection consume an already evaluated Frame State and cannot advance it. Previous-frame resources exchange only when a logical frame is explicitly committed.

## Current split and root cause

The dual backend was introduced as the B3a controlled migration path. It is still selected in four places:

1. `SceneRuntime` initializes `renderBackendId` to `resource-graph` and exposes `setRenderBackend()`.
2. `SceneRuntime.render()` chooses either legacy node color passes/composition or `ResourceGraphBackend.renderFrame()`.
3. `StaticSceneCanvas` defaults to Graph; an explicit stored legacy diagnostic override remains available.
4. `acceptanceCapture` deliberately renders legacy and Graph pairs. Those pairs diagnose migration; they are not Native truth.

The old acceptance directory contains NanoMusic-only images and reports. It has no Wallpaper Engine version, source hash, reproducible Native input profile, or Native frame provenance, so `backendAccepted=true` cannot establish visual correctness.

The 2026-10-11 macOS audit found that the implemented Graph default had already advanced beyond this ADR's original switch policy. This audit preserves the existing production selection; it does not certify that the original gates passed. Remaining ownership and Native evidence requirements below still block claims of complete compatibility and Legacy deletion. See `docs/WallpaperEngine_Scene_Mac_Compatibility_2026-10-11.md` for actual host results.

## Current Graph reads from legacy-owned runtime state

`ResourceGraphBackendHost` currently exposes the following migration debts:

| Dependency | Current owner | Graph use | Required replacement |
| --- | --- | --- | --- |
| `nodeState()` | runtime resource owner + graph-entry snapshot | copied world matrix, own/ancestor visibility and instance count; borrowed geometry, instance attributes and source material | resource table and immutable evaluated material/render-state descriptor |
| `nodeTexture()` | legacy runtime node | base and virtual texture lookup | Scene resource table keyed by IR resource id |
| source material uniforms | mutable Three material, copied into Graph-owned material storage | tint, opacity, UV transform and generic-image/particle ABI values; Graph changes only its own draw uniforms | evaluated node/effect values in Frame State plus immutable material ABI |
| `particleState()` | runtime particle evaluator + graph-entry snapshot | copied matrix/visibility and borrowed instance geometry/material descriptor | normalized particle buffer and resource table; particle draw material is now Graph-owned |
| clock, user properties, audio and pointer | graph-entry owned input snapshot | pass evaluation reads the same immutable input for the entire traversal | evaluated constants/combos in Frame State; no property evaluation in Graph |
| `updateTransforms()` | legacy Three scene | world-matrix refresh at Graph entry before node snapshots | world matrices committed by Frame Evaluator |
| `sceneLights()` / ambient | legacy Three lights/runtime | lighting input | immutable evaluated light snapshot |

Graph already owns target pooling, explicit pass execution, history target allocation, WPE shader programs, and final scene accumulation. Those are retained. The table above is the remaining semantic coupling; none is an allowed long-term production dependency.

## State mutation audit

`applyFrame(delta)` currently captures a small host-input snapshot, then advances SceneScript, evaluates properties, mutates Three transforms and material uniforms, updates dynamic text/Puppet, and advances particles for positive delta. This is state evaluation mixed with legacy object mutation rather than a pure Frame Evaluator.

`render()` does not normally advance elapsed time or particles, but it is not side-effect free: Graph execution mutates target/resource bookkeeping, stages history writes, and promotes the preceding history when scene time advances. Graph-entry clock, properties, audio and pointer are captured once and discarded after execution (including exceptions). `setRenderBackend()` forces a render. Active resize also renders. Initial presentation calls `applyFrame()` and renders twice. Pointer handlers and Puppet controls can call `applyFrame()` outside the animation tick. Consequently, repeated rendering/evaluation at one logical time and history contamination remain possible.

Pause resize is safer: it presents an immutable paused composite without applying state. Absolute capture rewinds SceneScript, Puppet, particles, and Graph history when seeking backward, but its meaning is currently “rewind then simulate bounded delta,” not a general stateless sample. This distinction must remain explicit in tests.

## Enforced migration rules

- New Native corpus tooling writes only under `tests/scene-native-baselines/`; it never reads NanoMusic output as truth.
- Native evidence changes only through the explicit `scene:native:record` command.
- Corpus discovery has no scene-ID allowlist. `sceneResourceHash` identifies the exact Native package (`project.json` + `scene.pkg` for packaged samples); `preparedResourceHash` independently detects changes in all NanoMusic extracted/derived resources.
- `scene:native:check` fails for a new sample, stale content hash, missing metadata, or missing declared Native frames.
- Raw Native PNG/RDC files may stay local; committed metadata retains content hashes and trace provenance.
- Existing `.scene-acceptance` output remains Graph/legacy diagnostic evidence only.

## Default switch and legacy deletion gate

Do not switch the application default until all corpus entries have current Native evidence; every corpus scene compiles; the final `scene:color` dependency cone has no unsupported/unimplemented pass, atomic effect failure, missing sampler, `GraphAdapterMissing`, or `ParticleGraphAdapterMissing`; Graph no longer reads legacy mesh/material/particle/FBO state; frame commit semantics pass pause/resume/resize/screenshot/backend-switch tests; Native full-frame, region, and temporal thresholds pass; and Node/build plus desktop GPU corpus runs pass.

After the switch, legacy remains available only behind a development diagnostic control for one full regression cycle. Delete it only after a repository dependency audit proves production code no longer consumes legacy-only objects and the same gates stay green. No per-node mixed fallback is permitted during either period.


## 2026-10-23 consolidation scope

Interactive playback and acceptance now share the same primary-layer presentation decision. Inventory labels remain advisory and cannot suppress an executable scene. Graph passes capture an owned input snapshot once per execution; a later host update becomes visible at the next graph entry. Queue policy and plugin DTO publication have independent owners. None of these steps certifies Native fidelity or removes the geometry/material/particle dependencies listed above. Full evaluated-node snapshots and Legacy deletion remain separate migrations with the original gates intact.

The subsequent ownership step replaces live Mesh/parent traversal with captured draw state. Graph no longer calls world-matrix updates from individual passes. Base, procedural SceneColor and particle shader materials have Graph-owned uniforms; texture handles remain borrowed and are never cloned or disposed by that cache. Arrays, typed arrays, vectors and structured uniform values are copied with storage reuse. This does not yet make geometry/particle buffers or material descriptors immutable resources, and property evaluation/history semantics remain separate migration gates. Four macOS diagnostic scenes at 0/1/5 seconds retain exact pixels against the preceding candidate; this is regression evidence, not Native equivalence.
