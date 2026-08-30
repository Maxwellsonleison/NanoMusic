export function parseUserPropertyAssignments(assignments: readonly string[]) {
  const result: Record<string, unknown> = {};
  for (const assignment of assignments) {
    const separator = assignment.indexOf("=");
    if (separator < 0) throw new Error(`user property must use name=value: ${assignment}`);
    const name = assignment.slice(0, separator).trim();
    if (!name) throw new Error(`user property requires a non-empty name: ${assignment}`);
    if (Object.prototype.hasOwnProperty.call(result, name)) throw new Error(`duplicate user property: ${name}`);
    const sourceValue = assignment.slice(separator + 1);
    try {
      result[name] = JSON.parse(sourceValue);
    } catch {
      result[name] = sourceValue;
    }
  }
  return result;
}

export function parseWallClockEpoch(value: string) {
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) throw new Error(`wall clock must be an ISO date/time: ${value}`);
  return new Date(epoch).toISOString();
}
