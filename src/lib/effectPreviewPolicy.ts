export const EFFECT_PREVIEW_MAX_ACTIVE = 2;
export const EFFECT_PREVIEW_ROTATION_MS = 4000;

/** A fixed decoder budget shared by both platforms; offscreen ids never qualify. */
export function chooseAnimatedPreviews<Id extends string>(
  visible: readonly Id[],
  priorities: readonly (string | null | undefined)[],
  phase: number,
  enabled: boolean,
): Id[] {
  if (!enabled) return [];
  const available = [...new Set(visible)];
  const selected = [...new Set(priorities)].filter((id): id is Id => id !== null && id !== undefined && available.includes(id as Id)).slice(0, EFFECT_PREVIEW_MAX_ACTIVE);
  const remaining = available.filter(id => !selected.includes(id));
  const slots = EFFECT_PREVIEW_MAX_ACTIVE - selected.length;
  const start = remaining.length ? Math.max(0, Math.floor(phase)) * slots % remaining.length : 0;
  for (let i = 0; i < Math.min(slots, remaining.length); i++) selected.push(remaining[(start + i) % remaining.length]);
  return selected;
}
