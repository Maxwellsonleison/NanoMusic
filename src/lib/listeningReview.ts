export type ReviewPeriod = "week" | "month";

// Use calendar arithmetic rather than 24-hour increments so DST and local
// midnight agree with the dates displayed in the listening journal.
export function reviewRange(period: ReviewPeriod, offset: number, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "week") start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7);
  else { start.setDate(1); start.setMonth(start.getMonth() + offset); }
  const end = new Date(start);
  if (period === "week") end.setDate(end.getDate() + 7);
  else end.setMonth(end.getMonth() + 1);
  const dayBoundaries = [start.getTime()];
  const cursor = new Date(start);
  while (cursor < end) { cursor.setDate(cursor.getDate() + 1); dayBoundaries.push(cursor.getTime()); }
  return { startMs: start.getTime(), endMs: end.getTime(), dayBoundaries };
}

export function rankedItems<T extends { plays: number; listeningTimeMs: number }>(items: T[], metric: "plays" | "time"): T[] {
  return [...items].sort((a, b) => metric === "time"
    ? b.listeningTimeMs - a.listeningTimeMs || b.plays - a.plays
    : b.plays - a.plays || b.listeningTimeMs - a.listeningTimeMs);
}
