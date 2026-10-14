// Count time only while the media reports actual playback. Seeking, buffering,
// paused time and large timer gaps after sleep must not inflate listening time.
export class ListeningTracker {
  private path?: string;
  private started = false;
  private since?: number;
  private readonly write: (path: string, startMs: number, endMs: number) => void;
  private readonly record: (path: string) => void;
  private readonly now: () => number;
  constructor(write: (path: string, startMs: number, endMs: number) => void,
    record: (path: string) => void, now = () => Date.now()) {
    this.write = write; this.record = record; this.now = now;
  }

  select(path?: string) {
    this.stop();
    this.path = path;
    this.started = false;
  }
  relocate(oldPath: string, newPath: string) {
    if (this.path === oldPath) this.path = newPath;
  }
  resume() {
    if (!this.path || this.since !== undefined) return;
    if (!this.started) { this.started = true; this.record(this.path); }
    this.since = this.now();
  }
  flush() {
    if (this.since === undefined || !this.path) return;
    const end = this.now();
    const elapsed = end - this.since;
    if (elapsed > 0 && elapsed <= 15000) this.write(this.path, this.since, end);
    this.since = end;
  }
  stop() { this.flush(); this.since = undefined; }
}
