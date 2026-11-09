/** Poll completion without forcing LINK_STATUS/info-log readbacks. A cancelled
 * Scene may already have deleted its programs/context before the next task. */
export async function waitForSceneShaderPrograms(
  gl: Pick<WebGLRenderingContext, "getProgramParameter" | "isContextLost">,
  completionStatus: number,
  programs: readonly WebGLProgram[],
  cancelled: () => boolean,
  yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 4)),
) {
  let pending = [...new Set(programs)];
  while (pending.length) {
    if (cancelled() || gl.isContextLost()) throw new DOMException("Scene shader warmup was cancelled.", "AbortError");
    pending = pending.filter(program => !gl.getProgramParameter(program, completionStatus));
    if (pending.length) await yieldTask();
  }
  if (cancelled() || gl.isContextLost()) throw new DOMException("Scene shader warmup was cancelled.", "AbortError");
}
