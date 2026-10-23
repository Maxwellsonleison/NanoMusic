import * as THREE from "three";
import { captureGraphMaterialState, type GraphMaterialState, type GraphShaderMaterialState } from "./sceneGraphMaterials.ts";

/** Evaluated CPU state at the runtime/graph boundary. Geometry, instance
 * attributes are borrowed resources, stable for this
 * synchronous frame. The graph owns its draw objects and material uniforms;
 * it must neither traverse the runtime hierarchy nor update its transforms. */
export type GraphDrawState<G extends THREE.BufferGeometry = THREE.BufferGeometry, M = GraphMaterialState> = Readonly<{
  geometry: G;
  material: M;
  matrixWorld: THREE.Matrix4;
  visible: boolean;
  ancestorsVisible: boolean;
  frustumCulled: boolean;
  instances?: Readonly<{
    count: number;
    matrix: THREE.InstancedBufferAttribute;
    color: THREE.InstancedBufferAttribute | null;
  }>;
}>;

/** The evaluator must commit world matrices before capturing any node. */
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.ShaderMaterial>): GraphDrawState<G, GraphShaderMaterialState>;
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.Material | THREE.Material[]>): GraphDrawState<G>;
export function captureGraphDrawState<G extends THREE.BufferGeometry>(mesh: THREE.Mesh<G, THREE.Material | THREE.Material[]>): GraphDrawState<G> {
  let ancestorsVisible = true;
  for (let parent = mesh.parent; ancestorsVisible && parent; parent = parent.parent) ancestorsVisible = parent.visible;
  return Object.freeze({
    geometry: mesh.geometry,
    material: captureGraphMaterialState(mesh.material),
    matrixWorld: mesh.matrixWorld.clone(),
    visible: mesh.visible,
    ancestorsVisible,
    frustumCulled: mesh.frustumCulled,
    instances: mesh instanceof THREE.InstancedMesh ? Object.freeze({
      count: mesh.count, matrix: mesh.instanceMatrix, color: mesh.instanceColor,
    }) : undefined,
  });
}

export type GraphParticleDrawState = GraphDrawState<THREE.InstancedBufferGeometry, GraphShaderMaterialState>;
