export type NativeRequestOutcome = "resolved" | "rejected";
type PendingRequest = { id: number; action: string; sent: number };
type RequestEvent = PendingRequest & { outcome: "sent" | NativeRequestOutcome; at: number; error?: string };
let ledgerSerial = 0;

/** Observation only: an overdue request remains pending, never manufactured
 * into a transport timeout or cancelled to make latency statistics smaller. */
export class NativeRequestAccounting {
  private readonly instanceId = ++ledgerSerial;
  private nextId = 0;
  private resolved = 0;
  private rejected = 0;
  private pending = new Map<number, PendingRequest>();
  private events: RequestEvent[] = [];
  private droppedEvents = 0;
  private peakPending = 0;
  private readonly capacity: number;

  constructor(capacity = 240) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Invalid request event capacity");
    this.capacity = capacity;
  }

  private record(event: RequestEvent) {
    this.events.push(event);
    if (this.events.length > this.capacity) { this.events.shift(); this.droppedEvents++; }
  }

  begin(action: string, now: number) {
    const request = { id: ++this.nextId, action, sent: now };
    this.pending.set(request.id, request);
    this.peakPending = Math.max(this.peakPending, this.pending.size);
    this.record({ ...request, outcome: "sent", at: now });
    return request.id;
  }

  settle(id: number, outcome: NativeRequestOutcome, now: number, error?: unknown) {
    const request = this.pending.get(id);
    if (!request) return false;
    this.pending.delete(id);
    if (outcome === "resolved") this.resolved++; else this.rejected++;
    this.record({ ...request, outcome, at: now, ...(error === undefined ? {} : { error: String(error).slice(0, 256) }) });
    return true;
  }

  snapshot(now: number) {
    const pending = [...this.pending.values()].map(request => ({ ...request, ageMs: Math.max(0, now - request.sent) }));
    return { schemaVersion: 1, instanceId: this.instanceId, scope: "current AndroidPlayback instance", at: now,
      sent: this.nextId, resolved: this.resolved, rejected: this.rejected,
      pendingCount: pending.length, peakPending: this.peakPending,
      pendingOver500ms: pending.filter(p => p.ageMs > 500).length,
      pendingOver10s: pending.filter(p => p.ageMs > 10000).length,
      oldestPendingAgeMs: Math.max(0, ...pending.map(p => p.ageMs)),
      pending, events: this.events.map(event => ({ ...event })), droppedEvents: this.droppedEvents,
      transportTimeouts: "NOT_VERIFIED", timeoutScope: "No transport deadline is imposed; pending ages are observations, not timeout outcomes." };
  }
}
