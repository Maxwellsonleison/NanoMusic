import fs from "node:fs";
import path from "node:path";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { inspectPuppetTrackTimeline, parsePuppetModel, samplePuppetTrackFrames } from "../src/lib/scene/scenePuppet.ts";
import { createPuppetBindPose } from "../src/lib/scene/scenePuppetPose.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";

type FixtureIndex = { schemaVersion: number; fixtures: { id: string; rootDir: string; manifestPath: string; sceneJsonPath?: string }[] };
type JsonRecord = Record<string, unknown>;

const registryOutput = process.env.NANOMUSIC_SCENE_CONFORMANCE_OUTPUT
  ?? path.resolve("tests/.scene-fixtures");
const index = JSON.parse(fs.readFileSync(path.join(registryOutput, "index.json"), "utf8")) as FixtureIndex;
if (index.schemaVersion !== 1) throw new Error(`Unsupported fixture index schema: ${index.schemaVersion}`);
const reportsDir = path.join(registryOutput, "reports");
fs.mkdirSync(reportsDir, { recursive: true });

const record = (value: unknown): JsonRecord => value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const matrix = (elements: readonly number[]) => elements.map(round);
const loadParticlePresets = (rootDir: string) => {
  const particleRoot = path.join(rootDir, "particles");
  const result: Record<string, unknown> = {};
  if (!fs.existsSync(particleRoot)) return result;
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) {
        const relative = path.relative(rootDir, fullPath).replaceAll("\\", "/");
        result[relative] = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      }
    }
  };
  visit(particleRoot);
  return result;
};

for (const fixture of index.fixtures) {
  const manifest = JSON.parse(fs.readFileSync(fixture.manifestPath, "utf8"));
  const scenePath = fixture.sceneJsonPath ?? manifest.sceneJsonPath;
  if (typeof scenePath !== "string") throw new Error(`Fixture ${fixture.id} has no scene JSON path`);
  const source = JSON.parse(fs.readFileSync(path.join(fixture.rootDir, scenePath), "utf8"));
  const projectProperties = record(JSON.parse(fs.readFileSync(path.join(fixture.rootDir, "project.json"), "utf8")).general).properties ?? {};
  const ir = parseSceneIr(source, manifest, loadParticlePresets(fixture.rootDir), projectProperties as Record<string, never>);
  const graph = compileRenderGraph(ir, manifest);
  const dependencyByNode = new Map((manifest.dependencies?.nodes ?? []).map((node: JsonRecord) => [String(node.id), node]));
  const rawById = new Map((Array.isArray(source.objects) ? source.objects : []).map((node: JsonRecord) => [String(node.id), node]));
  const puppetTrace = (manifest.dependencies?.nodes ?? []).flatMap((dependency: JsonRecord) => {
    const puppetPath = dependency.puppetPath;
    if (typeof puppetPath !== "string") return [];
    const bytes = fs.readFileSync(path.join(fixture.rootDir, puppetPath));
    let model;
    try {
      model = parsePuppetModel(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    } catch (error) {
      return [{
        nodeId: String(dependency.id),
        geometry: "puppet",
        materialGraphIsolated: true,
        puppetPath,
        parseError: error instanceof Error ? error.message : String(error),
      }];
    }
    const pose = createPuppetBindPose(model);
    const raw = rawById.get(String(dependency.id)) ?? {};
    const runtimeNode = ir.nodes.find((node) => node.id === String(dependency.id));
    if (!runtimeNode) throw new Error(`Puppet dependency ${String(dependency.id)} is absent from Scene IR`);
    const materialGraphIsolated = runtimeNode.kind === "unsupported";
    if (!materialGraphIsolated && (runtimeNode.kind !== "image" || runtimeNode.puppetPath !== puppetPath)) {
      throw new Error(`Puppet dependency ${String(dependency.id)} did not enter Geometry/Pose IR`);
    }
    if (runtimeNode.kind === "image" && runtimeNode.sequence) throw new Error(`Puppet dependency ${String(dependency.id)} was overwritten by SpriteSheet geometry`);
    return [{
      nodeId: String(dependency.id),
      geometry: "puppet",
      materialGraphIsolated,
      puppetPath,
      modelVersion: model.version,
      skeletonVersion: model.skeletonVersion,
      animationVersion: model.animationVersion,
      skeletonAudit: model.skeletonAudit,
      cropOffset: dependency.cropOffset ?? null,
      pivot: record(raw).origin ?? null,
      position: record(raw).origin ?? record(raw).position ?? null,
      sequenceOverrodeGeometry: runtimeNode.kind === "image" && Boolean(runtimeNode.sequence),
      bones: model.bones.map((bone, index) => ({
        index, fileParent: bone.parent, bindParent: bone.bindParent ?? bone.parent, animationParent: bone.animationParent ?? bone.parent,
        bindMatrix: matrix(bone.bindMatrix), globalBindMatrix: matrix(pose.globalBindMatrices[index].elements),
        finalSkinMatrix: matrix(pose.globalBindMatrices[index].clone().multiply(pose.inverseBindMatrices[index]).elements),
      })),
      animationTimeline: model.animations.map((animation) => {
        const trackAudit = animation.tracks.map((track) => inspectPuppetTrackTimeline(animation, track));
        const sampleSeconds = [0, .25, .5, .75, 1].map((fraction) => animation.frameCount / animation.fps * fraction);
        return {
          id: animation.id,
          mode: animation.mode,
          fps: animation.fps,
          frameCount: animation.frameCount,
          cycleSeconds: round(animation.frameCount / animation.fps),
          trackCount: animation.tracks.length,
          blendCurveTracks: animation.blendCurves.length,
          scalarCurveTracks: animation.scalarCurves.length,
          blendCurveSampleCounts: [...new Set(animation.blendCurves.map((curve) => curve.values.length))],
          scalarCurveSampleCounts: [...new Set(animation.scalarCurves.map((curve) => curve.values.length))],
          storedFrameCounts: [...new Set(trackAudit.map((track) => track.storedFrameCount))],
          terminalEndpointTracks: trackAudit.filter((track) => track.hasTerminalEndpoint).length,
          terminalDuplicateTracks: trackAudit.filter((track) => track.terminalDuplicatesFirst).length,
          events: animation.events.map((event) => ({
            name: event.name,
            timeSeconds: round(event.timeSeconds),
            frame: event.frame ?? null,
          })),
          sampleFrames: sampleSeconds.map((seconds) => ({
            seconds: round(seconds),
            ...(animation.tracks[0] ? samplePuppetTrackFrames(animation, animation.tracks[0], seconds) : { left: 0, right: 0, blend: 0 }),
          })),
        };
      }),
      animationLayers: runtimeNode.kind === "image"
        ? runtimeNode.puppetAnimationLayers?.map((layer) => ({
          animationId: layer.animationId,
          name: layer.name ?? null,
          initialPlayback: layer.initialPlayback ?? "running",
          startOnAnimationEvent: layer.startOnAnimationEvent ?? null,
        })) ?? []
        : [],
    }];
  });
  const nodeTrace = ir.nodes.map((node) => {
    const dependency = dependencyByNode.get(node.id);
    const nodePasses = graph.passes.filter((pass) => pass.nodeId === node.id);
    const blockingPasses = nodePasses.filter((pass) => !pass.supported && pass.blocksNode !== false);
    const optionalUnsupportedPasses = nodePasses.filter((pass) => !pass.supported && pass.blocksNode === false);
    const hasExecutableSource = nodePasses.some((pass) => (
      pass.kind === "base-texture" || pass.kind === "solid-color" || pass.kind === "scene-capture" || pass.kind === "particle-sprite" || pass.kind === "particle-refract"
    ) && pass.supported);
    const route = node.kind === "unsupported" ? "isolated"
      : hasExecutableSource && blockingPasses.length === 0 ? "graph-executor"
        : nodePasses.length > 0 ? "isolated" : "preview";
    return {
      id: node.id,
      sourceType: node.kind === "unsupported" ? node.sourceType : node.kind,
      route,
      reason: node.kind === "unsupported" ? node.reason : undefined,
      materials: dependency?.materials ?? [],
      puppetPath: dependency?.puppetPath,
      visualKind: dependency?.visualKind,
      passIds: nodePasses.map((pass) => pass.id),
      blockingPassIds: blockingPasses.map((pass) => pass.id),
      optionalUnsupportedPassIds: optionalUnsupportedPasses.map((pass) => pass.id),
    };
  });
  const executionPaths = nodeTrace.reduce((counts, node) => {
    if (node.route === "graph-executor") counts.graphExecutor += 1;
    else if (node.route === "isolated") counts.isolated += 1;
    else if (node.route === "preview") counts.preview += 1;
    else counts.legacyRuntime += 1;
    return counts;
  }, { graphExecutor: 0, legacyRuntime: 0, isolated: 0, preview: 0 });
  const report = {
    schemaVersion: 1,
    fixture: { id: fixture.id, rootDir: fixture.rootDir },
    capabilityFingerprint: {
      packageVersion: manifest.source?.packageVersion,
      assets: manifest.assets?.length ?? 0,
      materials: manifest.dependencies?.materials?.length ?? 0,
      dependencies: manifest.dependencies?.nodes?.length ?? 0,
      capabilities: manifest.capabilities,
      compatibility: manifest.compatibility,
    },
    renderGraph: graph,
    nodeTrace,
    unsupportedPasses: graph.passes.filter((pass) => !pass.supported).map((pass) => ({
      ...pass,
      isolationScope: pass.sourceMaterialPath?.replaceAll("\\", "/").toLowerCase().includes("/effects/") ? "optional-effect" : "base-material",
    })),
    visualCoverage: graph.coverage,
    executionPaths,
    puppetTrace,
    passThumbnails: graph.passes.map((pass) => ({
      passId: pass.id,
      status: "not-captured",
      sourcePreview: pass.samplers.map((sampler) => manifest.assets?.find((asset: JsonRecord) => asset.path === sampler.textureId)?.debugPreviews?.find((preview: unknown) => typeof preview === "string" && /display\.png|embedded\.(png|jpe?g|gif)$/i.test(preview))).filter(Boolean),
      reason: "Release renderer capture is performed by the desktop conformance harness.",
    })),
    frameCapture: { status: "not-captured", requiredFrames: ["first", "middle", "loop"], reason: "This offline graph runner does not create a WebGL/Tauri release surface." },
  };
  fs.writeFileSync(path.join(reportsDir, `${fixture.id}.json`), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${fixture.id}: graph=${executionPaths.graphExecutor} isolated=${executionPaths.isolated} preview=${executionPaths.preview} passes=${graph.passes.length} unsupported=${report.unsupportedPasses.length}`);
}
