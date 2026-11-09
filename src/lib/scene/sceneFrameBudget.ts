/** Per-runtime Mac submission budget. It never changes scene/video clocks. */
export class SceneFrameBudget {
  private target = 60;
  private readonly minimumFps: 15 | 30;
  constructor(minimumFps: 15 | 30 = 15) { this.minimumFps = minimumFps; }
  private overloaded = 0;
  private healthy = 0;
  private previousLimit?: number;
  private changes = 0;
  private readonly recentWork: { intervalMs: number; workMs: number }[] = [];
  private readonly reductions: { fps: number; samples: { intervalMs: number; workMs: number }[] }[] = [];

  limit(ceiling: number) { return Math.min(ceiling, this.target); }

  observe(intervalMs: number, workMs: number, ceiling: number) {
    const limit = this.limit(ceiling);
    // Policy transitions (pause/visibility/energy) are not workload samples.
    if (this.previousLimit !== limit) {
      this.previousLimit = limit;
      this.overloaded = this.healthy = 0;
      return;
    }
    if (!Number.isFinite(intervalMs) || !Number.isFinite(workMs) || intervalMs <= 0 || intervalMs > 500) return;
    this.recentWork.push({ intervalMs, workMs });
    if (this.recentWork.length > 24) this.recentWork.shift();
    const budget = 1000 / limit;
    // High utilization alone is not missed throughput. A video upload can
    // consume most of one budget while presentation still keeps its cadence.
    // Reduce only for measured submission backlog or sustained over-budget
    // work; otherwise a healthy 30fps graph is unnecessarily held at 20fps.
    const heavy = intervalMs > budget * 1.35 || workMs > budget * 1.1;
    this.overloaded = heavy ? this.overloaded + 1 : Math.max(0, this.overloaded - 1);
    this.healthy = !heavy && workMs < budget * .4 ? this.healthy + 1 : 0;
    const tiers = [60, 30, 20, 15];
    if (this.overloaded >= 8 && limit > this.minimumFps) {
      this.target = tiers.find(fps => fps < limit && fps >= this.minimumFps) ?? this.minimumFps;
      this.changes++;
      this.reductions.push({ fps: this.target, samples: [...this.recentWork] });
      if (this.reductions.length > 4) this.reductions.shift();
      this.overloaded = this.healthy = 0;
    } else if (this.healthy >= 240 && ceiling >= this.target && this.target < ceiling) {
      this.target = [...tiers].reverse().find(fps => fps > this.target) ?? ceiling;
      this.changes++;
      this.overloaded = this.healthy = 0;
    }
  }

  reset() { this.target = 60; this.overloaded = this.healthy = this.changes = 0; this.previousLimit = undefined; this.recentWork.length = this.reductions.length = 0; }
  evidence(ceiling: number) { return { fps: this.limit(ceiling), ceiling, changes: this.changes, reductions: this.reductions.map(item => ({ fps: item.fps, samples: item.samples.map(sample => ({ ...sample })) })) }; }
}
