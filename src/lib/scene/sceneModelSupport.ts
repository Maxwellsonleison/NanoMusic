/** Inventory standalone `model` layers from source, since older cached counts
 * may omit them. Desktop keeps its existing unsupported policy; Android clears
 * this limitation only after the opt-in pipeline actually loads these models.
 * Image-layer Puppet meshes are a separate path, including their MDL. */
export function unsupportedSceneModelLayers(scene: unknown): string[] {
  if (!scene || typeof scene !== "object" || !("objects" in scene) || !Array.isArray(scene.objects)) return [];
  return scene.objects.flatMap((node: unknown) => {
    if (!node || typeof node !== "object" || !("model" in node) || typeof node.model !== "string" || !node.model.trim()) return [];
    return [node.model];
  });
}
