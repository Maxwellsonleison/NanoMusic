# ADR: Wallpaper Engine Scene rendering authority and migration gates

Status: accepted for the migration period (2026-08-29)

## Decision

- Wallpaper Engine Native is the only visual truth source. Legacy output is diagnostic evidence, never a correctness baseline.
- `resource-graph` is the target production backend. `legacy-node-pipeline` is frozen except for migration diagnostics and decoupling work.
- A frame is evaluated once from time, wall clock, user properties, pointer, audio, media, random/event state, SceneScript, Puppet and particle state. Rendering, readback and backend selection must not advance that state.
- Graph fallback is explicit and local to the graph (`unsupported`, transparent, or passthrough according to the declared failure domain). A Graph node or pass must never call Legacy to obtain pixels.
- Native evidence is updated only by the explicit baseline importer. NanoMusic capture commands cannot write Native truth data.

## Why two backends still exist

The original Scene renderer materialized Wallpaper Engine semantics directly in Three.js nodes and effect materials. Resource Graph was introduced incrementally, so it still consumes several runtime-owned presentation objects while pass/resource semantics migrate. Removing Legacy immediately would erase useful diagnostics before Graph has independent inputs and complete Native coverage.

## Current ownership audit

The immutable host-input boundary is `SceneFrameSnapshot`: scene time/delta, civil time inputs, audio, media, pointer and user properties are captured before per-frame evaluation. SceneScript, Puppet clocks/geometry, attachment transforms, dynamic text and particle buffers are then updated by `SceneRuntime.applyFrame`. `render()` consumes the evaluated state; fixed-time acceptance uses `resetSimulationState()` plus `renderAtTime()`.

Graph is not yet fully independent. `ResourceGraphBackend` currently asks its host for evaluated node textures, meshes/geometry/material values, world transforms, lights, audio and user-property snapshots. In particular, final composition still copies tint/opacity from the evaluated source material, Puppet rasterization reads the runtime mesh, particles read runtime point buffers, and terminal WPE draws reuse source geometry. These are explicit migration dependencies, not hidden per-node Legacy execution, but they must become immutable Frame State fields before Legacy deletion.

State that can change during evaluation includes SceneScript outputs, Puppet layer cursors and skinned attributes, dynamic/script text textures, sprite/atlas UVs, particle pools and previous-frame history. GPU rendering and diagnostic readback must not mutate them. Backend-owned history is reset on deterministic seeks and committed only at the Graph frame boundary.

The 2026-08-29 audit found one backend-switch violation: Legacy Scroll evaluation mutated a shared Three.js texture transform, and Graph later inherited that phase before executing its own Scroll pass. The new general rule reconstructs the complete base/sequence UV every frame; Legacy alone applies its texture-transform Scroll, while Graph receives the immutable base UV and owns the authored Scroll pass.

## Native baseline policy

`tests/scene-native-baselines/corpus.json` discovers all valid numeric Scene packages under `doc`, records stable source and prepared-resource hashes, the capture profile, defaults and evidence status. Each scene has versionable `baseline.json` and `regions.json`; raw frames remain ignored. Import requires a monotonic presentation-timestamp manifest so VFR video is never treated as nominal-FPS truth. It also requires recorder provenance proving specified-window capture, disabled real-time zoom, disabled cursor burn-in, and exact source/output dimensions. Missing, stale, or geometrically uncontrolled Native evidence makes the completeness check fail. The importer supports an explicit replace-existing-runs transaction: new frames/trace and rebuilt corpus land before obsolete raw-run directories are removed.

The controlled 2026-08-29 recapture provides 9/9 current baselines (6252 frames): Action 4.48.1.0, 1024×576 source client, 1280×720 output, zoom/cursor disabled, PTS-preserving decode. The nine compressed source recordings remain on `E:\output`; baseline raw frames occupy approximately 4.55 GiB and the temporary extraction directory is empty.

## Default-switch and Legacy-deletion gates

The original migration policy required all of the following before making Graph the default. The 2026-10-11 audit found that `SceneRuntime` and `StaticSceneCanvas` already select Graph by default in the implementation. The Mac compatibility work preserves that selection; it does not claim that the gates below have passed. They remain requirements for complete compatibility and Legacy deletion.

1. Every corpus scene has current formal Native evidence and passes the configured aggregate whole-Scene threshold. Per-frame, region and temporal thresholds remain strict diagnostics; stochastic/event-driven phase differences do not require every sparse frame to independently exceed the aggregate threshold.
2. Every final `scene:color` dependency cone has no active unimplemented pass, missing required sampler, effect-atomic failure or particle adapter failure.
3. Graph no longer reads Legacy materials, color passes, particle objects or intermediate FBOs; it consumes immutable Frame State plus declared resources.
4. Repeat seek, continuous playback, pause/resume, resize, backend switch and scene switch tests show no state advancement or history contamination.
5. Node/Rust tests, production build and full real-WebView GPU corpus capture pass.

After those gates pass, `StaticSceneCanvas` may default to `resource-graph`, with Legacy retained behind a development diagnostic switch for one regression cycle. Legacy can be deleted only after a production-dependency audit proves that no Frame State or Graph resource is sourced from Legacy-only objects.

## Present blockers (2026-08-29)

- 广泛库抽样证明 `backend.accepted` 和 100% critical pass coverage 都可能伴随全黑输出。Acceptance 现在在 t=0/1/5/10 读取最终 framebuffer，新增 `acceptance.visual` 与 `acceptance.pass`；无人值守 CLI 会对后端拒绝或视觉异常返回失败。详细矩阵见 `docs/WallpaperEngine_Scene_Broad_Compatibility_2026-08-29.md`。
- Acceptance 索引进一步统一为 `pass / bounded-degradation / unsupported / capture-failed`：视觉健康但存在 effect/resource failure、unsupported pass、未实现 kind 或 coverage 缺口时只能进入有界降级；CLI 会在全部产物落盘后对任何非 `pass` 状态返回失败。
- 非标准 Scene 模板入口已按 `project.json.file` 修复并通过 `gifscene.pkg` GPU 重捕；缓存 manifest v23 自动淘汰旧的 `scene.json` 空根缓存。
- 空 `scenetexture` 覆盖、纯色 layer-composite 资源和 Engine `common_blur.h` 径向 helper 已按通用 ABI 修复。三场景重捕中，效果失败分别从 4→2、3→1、2→0；没有使用场景/节点 ID 分支。
- 跨 SceneColor 的命名 composelayer 仍缺独立 capture 子图语义；直接添加前向资源边可能形成真实循环，必须在 IR 中表达捕获范围后再实现。
- 3D 模型/PBR/spot light 主导的 Scene，以及依赖大量未映射 SceneScript/未知节点才能产生主画面的 Scene，继续显式 unsupported。它们不能通过预览图或 Legacy 回退伪造 85% 还原。

- The first nine PTS-preserving recordings exposed a recorder-level geometry defect (approximately 1.068× cursor-anchored zoom). Those runs were replaced by `controlled-run-01`; `scene:native:check` now passes 9/9 and no contaminated run remains in formal metadata.
- Batch Graph capture originally created one renderer per Scene. Disposed contexts remained live until GC, causing Chromium to reject context creation from the third Scene; forcing context loss per Scene caused Chromium's repeated-loss blocker instead. Acceptance now reuses one `SceneRuntime`/canvas for the batch and clears Scene state through `load()`. A 3-Scene smoke and the subsequent 9-Scene capture completed with no context failure.
- Visible raster text used to be registered only as an `_rt_imageLayerComposite` sampler and was omitted from Graph's SceneColor node list. It is now a first-class Graph image input with neutral tint/opacity after Canvas style baking. Native recapture confirms clocks/dates render in scenes 291, 340, 361 and 376, but WPE text point-size/placement parity is still incomplete.
- Particle object instance overrides now preserve `lifetime`, `rate` and `speed` as well as alpha/colour/count/size. This improves scene 376 temporal similarity from 95.6% to 99.2%, but its rose-petal systems still produce visibly denser/saturated fragments than Native and require a verified genericparticle colour/atlas contract.
- The controlled comparisons are 264 = 90.7%, 283 = 69.8%, 291 = 72.7%, 301 = 87.6%, 335 = 76.2%, 340 = 87.5%, 356 = 88.0%, 361 = 85.6%, 376 = 86.3%: 6 aggregate pass, 3 bounded degradation, 0 unsupported. Frame/region/temporal warnings remain recorded through `strictPass=false` and are not hidden by the aggregate policy.
- Native↔Legacy and Native↔Graph scores differ by only about ±0.05 for most scenes. The large 291 title/portrait animation/SceneColor-blend mismatch and 335 colour/composelayer/foreground mismatch are therefore shared IR/Frame Evaluator blockers, not justification for a Graph-to-Legacy pixel fallback.
- Scene 301 has two Puppet MDL variants without a usable `MDLV` mesh block and one missing auxiliary BlurPrecise sampler; its available video comparison passes the static-frame average but misses the combined temporal target.
- One custom particle material profile (`halo_1`) in scene 376 remains unsupported. It is isolated rather than executed, so it cannot introduce an opaque or corrupted fallback layer.
- The remaining runtime mesh/material/particle reads described above prevent Graph from satisfying the independent Frame State ownership gate.

The implementation now defaults to Graph, with Legacy retained for explicit diagnostics. The earlier statement that Legacy remained the default was stale and was corrected by the 2026-10-11 code audit. `accepted=true` means only that the Graph request was selected; it is not a claim of Native visual equivalence.
