/** Evaluator-owned identity. Redraws reuse it; input evaluation can revise a
 * frame without exchanging its previous-frame resources. A reset changes epoch. */
export type SceneFrameCommit = Readonly<{ epoch: number; step: number; revision: number }>;

export class SceneFrameCommitClock {
  private time: number | undefined;
  private current: SceneFrameCommit = Object.freeze({ epoch: 0, step: 0, revision: 0 });

  get snapshot() { return this.current; }

  commit(timeSeconds: number, simulationStep = false): SceneFrameCommit {
    const time = Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds) : 0;
    if (this.time !== undefined && time < this.time) this.reset();
    const advance = this.time === undefined || time !== this.time || simulationStep;
    this.current = Object.freeze({
      epoch: this.current.epoch,
      step: this.current.step + Number(advance),
      revision: this.current.revision + 1,
    });
    this.time = time;
    return this.current;
  }

  reset() {
    this.time = undefined;
    this.current = Object.freeze({ epoch: this.current.epoch + 1, step: 0, revision: 0 });
  }
}

/** Tracks successful history staging separately from graph attempts, so a
 * redraw is read-only with respect to history and a failed attempt can retry. */
export class SceneHistoryCommitTracker {
  private frame: SceneFrameCommit | undefined;
  private stagedRevision: number | undefined;

  begin(frame: SceneFrameCommit): "initial" | "reset" | "advance" | "redraw" {
    const previous = this.frame;
    const transition = !previous ? "initial"
      : frame.epoch !== previous.epoch || frame.step < previous.step ? "reset"
        : frame.step > previous.step ? "advance" : "redraw";
    if (transition !== "redraw") this.stagedRevision = undefined;
    this.frame = frame;
    return transition;
  }

  get needsStage() { return this.frame !== undefined && this.stagedRevision !== this.frame.revision; }
  staged() { this.stagedRevision = this.frame?.revision; }
  reset() { this.frame = undefined; this.stagedRevision = undefined; }
}
