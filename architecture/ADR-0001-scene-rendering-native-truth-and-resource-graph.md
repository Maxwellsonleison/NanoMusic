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

## Current evaluated-frame and resource boundary

Product `9389710` publishes one `SceneEvaluatedFrame` at the end of Runtime evaluation. The production Graph consumes that frame rather than capturing runtime Mesh/Material state at render entry. Lightweight standalone GPU fixtures retain an explicit compatibility publisher.

| Dependency | Current owner | Graph use | Remaining migration |
| --- | --- | --- | --- |
| node/particle draw state | CPU frame publisher | owned matrices, visibility, material descriptors and geometry resource descriptions | remove the mutable Three preparation adapter from Runtime |
| geometry and instance buffers | `SceneGeometryResourceTable` CPU versions / `GraphGeometryCache` GPU uploads | independent arrays, topology and instance counts; explicit retirement/disposal | broader performance qualification; estimates do not prove precise VRAM |
| constants and visibility | `SceneFrameEvaluator` | already evaluated per-pass values and audio adapter state | migrate the upstream Script/Pose/text/particle preparation into a pure CPU kernel |
| lights / ambient / pointer / audio / time | committed frame | stable values for every pass | civil clock, event/random input and replay state still need a complete pure evaluator contract |
| node/system/artifact textures | Runtime resource adapter | borrowed texture handles, including live video/canvas surfaces | normalized texture resource IDs and explicit update contracts |

Graph owns target pooling, explicit pass execution, history allocation, WPE programs, GPU geometry and final accumulation. Shader ABI normalization remains a renderer responsibility; Graph no longer evaluates RuntimeProperty or advances audio smoothing.

## State mutation audit

`applyFrame(delta)` currently captures a small host-input snapshot, then advances SceneScript, evaluates properties, mutates Three transforms and material uniforms, updates dynamic text/Puppet, and advances particles for positive delta. This is state evaluation mixed with legacy object mutation rather than a pure Frame Evaluator.

`render()` does not advance elapsed time or particles. Graph execution still mutates target/resource bookkeeping, but temporal exchanges now follow the evaluator's epoch/step/revision identity instead of comparing scene clocks. Successful input revisions can replace a step's canonical output; diagnostic redraws cannot. Before a repeated draw overwrites an authored feedback target, Graph preserves its accepted pixels. Failed draws cannot replace the accepted history and close any active GPU timer query while restoring caller render state. Production inputs are published before rendering; the active Graph execution releases its frame references after execution, including exceptions.

`setRenderBackend()` and active resize can render the same committed state again. Resize preserves and resamples historical pixels. Initial presentation submits its already evaluated composite twice without calling `applyFrame()` again. World matrices are committed at the end of `applyFrame()`, and Graph has no transform-update callback. Pointer handlers and Puppet controls can still invoke input evaluation outside the animation tick. This remains a mutable Three-based evaluator, not the complete pure Frame Evaluator described by the target architecture.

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

Interactive playback and acceptance now share the same primary-layer presentation decision. Inventory labels remain advisory and cannot suppress an executable scene. Graph passes consume the committed evaluator snapshot; a later host update becomes visible after a new CPU commit. Queue policy and plugin DTO publication have independent owners. None of these steps certifies Native fidelity or removes the geometry/material/particle dependencies listed above. The subsequent evaluated-node publication does not close the pure CPU preparation or Legacy deletion gates.

The subsequent ownership step replaces live Mesh/parent traversal with captured draw state. Base, procedural SceneColor and particle shader materials have Graph-owned uniforms; texture handles remain borrowed and are never cloned or disposed by that cache. Arrays, typed arrays, vectors and structured uniform values are copied with storage reuse. The material boundary now publishes independent program/render-state descriptors and evaluated uniform data; its weak adapter cache does not retain source materials through Graph. At that earlier stage geometry and particle buffers were borrowed and Graph evaluated some properties. Product `9389710` replaces both contracts as described above; the Runtime preparation adapter remains mutable.

The earlier epoch/step/revision regression exercises both storage-copy profiles in Chromium and macOS WKWebView, including redraw, resize, failed revision, successful replacement and reset at identical shader time. The candidate is `b1094a6`; exact evidence and remaining Native/P4 gates are recorded in `docs/architecture-consolidation-2026-10-23/README.md`. Synthetic pixels and NanoMusic scene-to-scene comparisons establish regression behavior, not Native visual equivalence.

The current full local regression covers 69 macOS WKWebView scenes at four timepoints: all 276 candidate PNGs exactly match product `b1094a6`, with unchanged compatibility failures. Authentic Wallpaper Engine Native evidence is still absent for all 69 usable entries. The matched-byte P4 control and formal incomplete gates are recorded in `docs/architecture-consolidation-2026-10-23/evaluator-validation/README.md`. Neither this regression nor the control certifies Native fidelity, pure evaluation, P4 closure or Legacy deletion.

## 2026-10-24 CPU preparation boundary

Product `68349d0` introduces `sceneCpuPreparation.ts`: explicit frame/policy inputs produce owned numeric transforms, light/surface values, audio-bar matrices, effect patches, text refresh decisions and sequence/window/scroll UVs. Runtime adapters consume those values and perform Three/Canvas writes. Civil time is captured once per frame for VM and dynamic text; host timezone/font policy remains platform dependent. This is a real computation boundary, but VM application, Puppet pose/attachments, particle integration and some material preparation still belong to the compatibility runtime. Publication still extracts draw state from that adapter. Complete CPU evaluation and Legacy deletion remain gated.

Geometry uploads now preserve interleaved instance divisors and share one upload for attribute aliases within a geometry. This does not certify resource residency or Native fidelity. The frozen pre-final candidate produced 204 matching PNGs for 51 scenes before capture was interrupted; lock state was subsequently confirmed. Final full-corpus, native timing and cache acceptance require an unlocked environment and fresh evidence. Four real Rust-handle/Node URL-cache rounds establish byte integrity and explicit release only. Wallpaper Engine evidence remains 0/69 and P4 remains open; details and provenance are recorded in `docs/architecture-consolidation-2026-10-23/cpu-preparation-validation/README.md`.
