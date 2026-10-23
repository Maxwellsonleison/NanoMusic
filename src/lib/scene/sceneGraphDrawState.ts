import * as THREE from "three";
import { SceneGeometryResourceTable, type SceneGeometryResource, type SceneAttributeResource } from "./sceneGeometryResources.ts";
import { captureGraphMaterialState, type GraphMaterialState, type GraphShaderMaterialState } from "./sceneGraphMaterials.ts";

/** Evaluated CPU state. Every mutable draw value belongs to this committed
 * frame; GPU upload objects are created exclusively by the graph backend. */
export type GraphDrawState<G = SceneGeometryResource, M = GraphMaterialState> = Readonly<{
  geometry: G;
  material: M;
  matrixWorld: THREE.Matrix4;
  visible: boolean;
  ancestorsVisible: boolean;
  frustumCulled: boolean;
  instances?: Readonly<{
    count: number;
    matrix: SceneAttributeResource;
    color: SceneAttributeResource | null;
  }>;
}>;

const compatibilityResources = new SceneGeometryResourceTable();

/** The evaluator must commit world matrices before capturing any node. */
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.ShaderMaterial>, resources?: SceneGeometryResourceTable): GraphDrawState<SceneGeometryResource, GraphShaderMaterialState>;
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.Material | THREE.Material[]>, resources?: SceneGeometryResourceTable): GraphDrawState;
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.Material | THREE.Material[]>, resources: SceneGeometryResourceTable = compatibilityResources): GraphDrawState {
  let ancestorsVisible = true;
  for (let parent = mesh.parent; ancestorsVisible && parent; parent = parent.parent) ancestorsVisible = parent.visible;
  return Object.freeze({
    geometry: resources.geometry(mesh.geometry),
    material: captureGraphMaterialState(mesh.material),
    matrixWorld: mesh.matrixWorld.clone(),
    visible: mesh.visible,
    ancestorsVisible,
    frustumCulled: mesh.frustumCulled,
    instances: mesh instanceof THREE.InstancedMesh ? Object.freeze({
      count: mesh.count, matrix: resources.attribute(mesh.instanceMatrix), color: mesh.instanceColor ? resources.attribute(mesh.instanceColor) : null,
    }) : undefined,
  });
}

export type GraphParticleDrawState = GraphDrawState<SceneGeometryResource, GraphShaderMaterialState>;
