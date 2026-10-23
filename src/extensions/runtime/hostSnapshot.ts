import type { VisualAdapterFrame } from "../contracts/visuals.ts";
import type { AudioAnalysisV1, LyricsSnapshotV1, ThemeHostSnapshot } from "../contracts/theme.ts";

const silent: AudioAnalysisV1 = Object.freeze({
  sequence: 0, sampledAtMonotonicMs: 0, active: false,
  bands: Object.freeze(Array(64).fill(0)), energy: 0, bass: 0, mid: 0, treble: 0, beat: 0,
});

/** Owns the player-to-plugin DTO boundary. No player identity or path escapes. */
export class PluginSnapshotPublisher {
  private trackKey: string | undefined;
  private token = "";
  private source: VisualAdapterFrame["lyrics"] | undefined;
  private lines: LyricsSnapshotV1["lines"] = Object.freeze([]);
  private lyrics: LyricsSnapshotV1 | null = null;
  private revision = 0;
  private sequence = 0;

  read(frame: VisualAdapterFrame, now: number, grants: { media: boolean; lyrics: boolean; audio: boolean }): ThemeHostSnapshot {
    const trackKey = frame.trackIdentity ?? JSON.stringify(frame.track);
    if (trackKey !== this.trackKey) {
      this.trackKey = trackKey;
      this.token = crypto.randomUUID();
      this.source = undefined;
      this.lyrics = null;
    }
    if (grants.lyrics) {
      if (this.source !== frame.lyrics) {
        this.source = frame.lyrics;
        this.lines = Object.freeze(frame.lyrics.map(line => Object.freeze({ startSeconds: line.time, text: line.text })));
        this.revision++;
        this.lyrics = null;
      }
      if (!this.lyrics || this.lyrics.activeIndex !== frame.lyricIndex) {
        this.lyrics = Object.freeze({ trackToken: this.token, revision: this.revision, lines: this.lines, activeIndex: frame.lyricIndex });
      }
    } else {
      this.source = undefined;
      this.lines = Object.freeze([]);
      this.lyrics = null;
    }
    const a = frame.analysisRef.current;
    return {
      media: grants.media ? {
        revision: Math.floor(frame.position * 4), trackToken: this.token,
        title: frame.track.title, artist: frame.track.artist, album: "",
        playing: frame.playing, positionSeconds: frame.position,
        durationSeconds: frame.duration || null, sampledAtMonotonicMs: now, artwork: null,
      } : null,
      lyrics: this.lyrics,
      audio: grants.audio ? {
        sequence: ++this.sequence, sampledAtMonotonicMs: now, active: a.sourceActive,
        bands: Array.from({ length: 64 }, (_, i) => (a.frequency[Math.floor(i * a.frequency.length / 64)] ?? 0) / 255),
        energy: a.energy, bass: a.bass, mid: a.mid, treble: a.treble, beat: a.beat,
      } : silent,
    };
  }
}
