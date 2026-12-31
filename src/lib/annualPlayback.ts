import type { LocalTrack } from "../BrowseViews";
import type { ListeningYear, Song } from "./listeningYear";

export function annualTrack(song: Song | undefined, local: Map<string | undefined, LocalTrack>) {
  const track = song && local.get(song.path);
  return track && track.available !== false && track.mediaKind !== "video" ? track : undefined;
}

// Rotate the ranked queue to start at the featured track. It can also be outside the top 50.
export function chapterQueue(report: ListeningYear, chapter: string, local: Map<string | undefined, LocalTrack>, choice?: Song) {
  const ranked = report.songs.slice(0, 50).map(song => annualTrack(song, local)).filter((t): t is LocalTrack => !!t);
  const features: Record<string, Song | undefined> = {
    loop: report.loop?.song, song: report.songs[0], night: report.night?.song,
    artist: report.artists[0]?.song, artists: report.artists[0]?.song, album: report.albums[0]?.song,
    seasons: report.seasons.find(Boolean)?.song,
    months: report.months.filter(m => m.winner).sort((a, b) => b.ms - a.ms)[0]?.winner?.song,
  };
  const offset = ({ cover: 1, time: 2, months: 3, playlist: 1 } as Record<string, number>)[chapter] ?? 0;
  const first = annualTrack(choice ?? features[chapter], local) ?? ranked[offset] ?? ranked[0];
  if (!first) return [];
  const i = ranked.findIndex(t => t.id === first.id);
  return i < 0 ? [first, ...ranked] : [...ranked.slice(i), ...ranked.slice(0, i)];
}

export type PlaybackSnapshot = {
  track?: LocalTrack;
  queue: LocalTrack[];
  position: number;
  playing: boolean;
  counted?: boolean;
};
export type AnnualPlayer = {
  snapshot: () => PlaybackSnapshot;
  gain: (value: number) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  load: (state: PlaybackSnapshot, preview: boolean, valid: () => boolean) => Promise<boolean>;
  clear: (queue: LocalTrack[]) => Promise<void>;
  failed: (error: unknown) => void;
};

// A temporary sequence of commands to the main player. Serialise bridge calls
// and check the latest intent after every await, including during an exit fade.
export class AnnualPlayback {
  private readonly player: () => AnnualPlayer;
  private readonly interval: number;
  private original?: PlaybackSnapshot;
  private revision = 0;
  private pending = Promise.resolve();
  private level = 1;
  private preview = false;
  private closing = false;

  constructor(player: () => AnnualPlayer, interval = 16) {
    this.player = player;
    this.interval = interval;
  }

  get active() { return !!this.original; }
  get canAdvance() { return this.active && this.preview && !this.closing; }
  get gain() { return this.level; }

  cue(queue: LocalTrack[]) {
    if (!this.original && !queue.length) return this.pending;
    this.original ??= this.player().snapshot();
    return this.schedule(queue);
  }

  close() {
    return this.original ? this.schedule(null) : this.pending;
  }

  // A normal player selection always supersedes an unfinished restoration.
  discard() {
    if (!this.original) return;
    ++this.revision;
    this.original = undefined;
    this.preview = false;
    this.level = 1;
    void this.player().gain(1).catch(this.player().failed);
  }

  private schedule(queue: LocalTrack[] | null) {
    this.closing = queue === null;
    const revision = ++this.revision;
    const valid = () => revision === this.revision;
    this.pending = this.pending.then(async () => {
      if (!valid()) return;
      const saved = this.original!;
      const current = this.player().snapshot();
      const same = this.preview && queue?.[0] && current.track?.id === queue[0].id;
      if (same || (!queue && !this.preview)) {
        if (!current.playing && (same || saved.playing)) {
          await this.fade(0, 0, valid);
          if (valid()) await this.player().resume();
        }
      } else {
        await this.fade(0, current.playing ? 260 : 0, valid);
        if (!valid()) return;
        if (!queue) {
          this.preview = false;
          if (!saved.track || !await this.player().load(saved, false, valid)) {
            if (valid()) await this.player().clear(saved.queue);
          }
        } else if (!queue.length) {
          await this.player().pause();
        } else {
          this.preview = true;
          await this.startPreview(queue, valid);
        }
      }
      if (!valid()) return;
      await this.fade(1, this.player().snapshot().playing ? 380 : 0, valid);
      if (!queue && valid()) {
        this.original = undefined;
        this.preview = false;
      }
    }).catch(error => {
      if (!valid()) return;
      this.player().failed(error);
      if (!queue) this.discard();
      else {
        this.level = 1;
        return this.player().gain(1).catch(this.player().failed);
      }
    });
    return this.pending;
  }

  private async startPreview(queue: LocalTrack[], valid: () => boolean) {
    // A missing drive or decoder must not trigger dozens of loads per page.
    for (let i = 0; i < Math.min(queue.length, 3) && valid(); i++) {
      const tracks = queue.slice(i);
      const state = { track: tracks[0], queue: tracks, position: 0, playing: true };
      if (await this.player().load(state, true, valid)) return;
    }
    if (valid()) await this.player().pause();
  }

  private async fade(target: number, duration: number, valid: () => boolean) {
    const from = this.level;
    if (target === from) return;
    const start = performance.now();
    while (valid()) {
      const t = duration ? Math.min(1, (performance.now() - start) / duration) : 1;
      this.level = from + (target - from) * t * t * (3 - 2 * t);
      await this.player().gain(this.level);
      if (t >= 1) return;
      await new Promise(resolve => setTimeout(resolve, this.interval));
    }
  }
}
