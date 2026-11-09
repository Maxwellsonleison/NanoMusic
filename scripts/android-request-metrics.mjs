// Pure reducer; it does not call the device or impose a transport deadline.
export function requestWindowMetrics(start, end) {
  if (!start || !end) return { status: 'NOT_VERIFIED', reason: 'Installed APK lacks complete request accounting' };
  if (start.instanceId !== end.instanceId) return { status: 'NOT_VERIFIED', reason: 'Playback adapter instance changed during the window' };
  const sent = end.sent - start.sent, resolved = end.resolved - start.resolved, rejected = end.rejected - start.rejected;
  if ([sent, resolved, rejected].some(x => !Number.isInteger(x) || x < 0)
    || sent + start.pendingCount !== resolved + rejected + end.pendingCount) {
    return { status: 'NOT_VERIFIED', reason: 'Request counters reset or conservation check failed', start, end };
  }
  return { status: 'OBSERVED', instanceId: end.instanceId, sent, resolved, rejected,
    pendingAtStart: start.pendingCount, pendingAtEnd: end.pendingCount,
    oldestPendingAgeMs: end.oldestPendingAgeMs, pendingOver500ms: end.pendingOver500ms, pendingOver10s: end.pendingOver10s,
    eventBufferDrops: end.droppedEvents - start.droppedEvents,
    actualTransportTimeouts: 'NOT_VERIFIED',
    scope: 'All AndroidPlayback commands in this window, including settlements of carry-in requests. Counts are complete within one adapter instance; pending age is not a transport timeout.' };
}
