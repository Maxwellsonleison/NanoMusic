export type EndReason = "ended" | "skip" | "error" | "removed" | "closed";
export type ListeningSession = {
  id: string; startedMs: number; utcOffsetMin: number;
  source: string; repeatMode: string; durationMs?: number;
};

// A session spans pauses, buffering, seeks and a temporary report preview.
// Only audible intervals count. A new selection or natural repeat gets a new ID.
export class ListeningTracker {
  private path?: string;
  private started = false;
  private session?: ListeningSession;
  private preview = false;
  private source = "library";
  private since?: number;
  private readonly write: (path: string, startMs: number, endMs: number, sessionId?: string) => void;
  private readonly record: (path: string, session: ListeningSession) => void;
  private readonly now: () => number;
  private readonly finish: (id: string, endMs: number, reason: EndReason) => void;
  constructor(write: ListeningTracker["write"], record: ListeningTracker["record"], now = () => Date.now(),
    finish: ListeningTracker["finish"] = () => {}) {
    this.write = write; this.record = record; this.now = now; this.finish = finish;
  }

  get counted() { return this.started; }
  select(path?: string, counted = false, source = "library") {
    this.end("skip");
    this.preview = false;
    this.path = path;
    this.source = source;
    this.started = counted;
  }
  setPreview(active: boolean) {
    this.stop();
    this.preview = active;
  }
  relocate(oldPath: string, newPath: string) {
    if (this.path === oldPath) this.path = newPath;
  }
  resume(repeatMode = "order", durationSeconds?: number) {
    if (this.preview || !this.path || this.since !== undefined) return;
    const now = this.now();
    if (!this.started) {
      this.started = true;
      this.session = {
        id: crypto.randomUUID(), startedMs: now, utcOffsetMin: -new Date(now).getTimezoneOffset(),
        repeatMode, source: this.source,
        durationMs: durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
          ? Math.round(durationSeconds * 1000) : undefined,
      };
      this.record(this.path, this.session);
    }
    this.since = now;
  }
  flush() {
    if (this.since === undefined || !this.path) return;
    const end = this.now();
    const elapsed = end - this.since;
    if (elapsed > 0 && elapsed <= 15000) this.write(this.path, this.since, end, this.session?.id);
    this.since = end;
  }
  stop() { this.flush(); this.since = undefined; }
  end(reason: EndReason) {
    this.stop();
    if (this.session) this.finish(this.session.id, this.now(), reason);
    this.session = undefined;
    this.started = false;
  }
}
