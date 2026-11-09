/** Android WebView shares compositor/GPU queues with native IPC delivery.
 * Bound work in flight, never wait synchronously and never skip graph passes.
 * Desktop scheduling does not call this class. */
export class SceneMobileGpuFence {
  private readonly fences: WebGLSync[] = [];
  private disabled = false;
  submissions = 0;
  deferredCallbacks = 0;
  failures = 0;
  private readonly capacity: number;
  constructor(capacity = 2) { this.capacity = capacity; }

  ready(gl: WebGL2RenderingContext | WebGLRenderingContext) {
    if (!("fenceSync" in gl)) return true;
    if (this.disabled || this.fences.length < this.capacity) return true;
    if (gl.isContextLost()) { this.fences.length = 0; return true; }
    const result = gl.clientWaitSync(this.fences[0]!, 0, 0);
    if (result === gl.TIMEOUT_EXPIRED) { this.deferredCallbacks++; return false; }
    gl.deleteSync(this.fences.shift()!);
    if (result === gl.WAIT_FAILED) { this.failures++; this.disabled = true; }
    return true;
  }

  submitted(gl: WebGL2RenderingContext | WebGLRenderingContext) {
    if (!("fenceSync" in gl) || this.disabled || gl.isContextLost() || typeof gl.fenceSync !== "function") return;
    // One executing and one pending complete frame preserve CPU/GPU overlap.
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) { this.failures++; this.disabled = true; return; }
    this.fences.push(fence);
    this.submissions++;
    gl.flush();
  }

  dispose(gl: WebGL2RenderingContext | WebGLRenderingContext) {
    if ("deleteSync" in gl && !gl.isContextLost()) for (const fence of this.fences) gl.deleteSync(fence);
    this.fences.length = 0;
  }

  /** Context loss already invalidates every old sync. Never poll/delete it
   * in the restored context, and never leave the in-flight cap disabled. */
  resetContext() { this.fences.length = 0; this.disabled = false; }

  snapshot() { return { submissions: this.submissions, deferredCallbacks: this.deferredCallbacks,
    failures: this.failures, pending: this.fences.length > 0, inFlight: this.fences.length, capacity: this.capacity, disabled: this.disabled }; }
}
