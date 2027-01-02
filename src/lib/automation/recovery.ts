import type { DesktopPlaylist } from "../desktopLibrary.ts";

type Snapshot = { lists: DesktopPlaylist[]; detail?: { id: number; members: string[] } };
type Source = {
  lists: () => Promise<DesktopPlaylist[]>;
  members: (id: number) => Promise<string[]>;
  current: () => number | undefined;
  publish: (snapshot: Snapshot) => void;
};

// Only reads are retried. Never retain the original write or its client grant.
export class PlaylistRecovery {
  private dirty = new Set<number>();
  private generation = 0;
  private active = true;
  private timer?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private source: Source;

  constructor(source: Source) {
    this.source = source;
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  start() {
    this.active = true;
    this.wake();
  }
  stop() {
    this.active = false;
    this.generation++;
    this.clearTimer();
  }
  wake() {
    if (!this.active || !this.dirty.size) return;
    this.attempts = 0;
    void this.read().catch(() => {});
  }
  // A concurrent manual edit invalidates a pending snapshot, even for a different list.
  invalidate() {
    if (!this.dirty.size) return;
    this.generation++;
    this.schedule();
  }
  async refresh(id: number) {
    this.dirty.add(id);
    this.attempts = 0;
    await this.read();
  }
  private schedule() {
    if (!this.active || this.timer !== undefined || this.attempts >= 3) return;
    const delay = [500, 2000, 8000][this.attempts++];
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.read().catch(() => {});
    }, delay);
  }
  private async read() {
    if (!this.active) throw Error("detached");
    this.clearTimer();
    const generation = ++this.generation;
    const check = () => {
      if (!this.active || generation !== this.generation) throw Error("superseded");
    };
    try {
      let lists = await this.source.lists();
      check();
      const id = this.source.current();
      let detail: Snapshot["detail"];
      if (id !== undefined && this.dirty.has(id)) {
        const item = lists.find((p) => p.id === id);
        const members = item ? await this.source.members(id) : [];
        check();
        if (item) {
          lists = await this.source.lists();
          check();
          if (lists.find((p) => p.id === id)?.revision !== item.revision || members.length !== item.trackCount)
            throw Error("stale");
        }
        if (this.source.current() === id) detail = { id, members };
      }
      this.source.publish({ lists, detail });
      this.dirty.clear();
    } catch (error) {
      if (generation === this.generation) this.schedule();
      throw error;
    }
  }
}
