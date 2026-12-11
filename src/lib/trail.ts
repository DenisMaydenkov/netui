// Recent samples of a value for this tab, for sparklines. Kept across page
// changes (module state), lost on reload; nothing is persisted.

const trails = new Map<string, { at: number; values: number[] }>();

/**
 * Adds `value` once per `at` (a query's dataUpdatedAt) and returns the last
 * `n` samples, oldest first. Safe to call on every render.
 */
export function sample(key: string, value: number | undefined, at: number, n = 40): number[] {
  let t = trails.get(key);
  if (!t) trails.set(key, (t = { at: 0, values: [] }));
  if (value != null && Number.isFinite(value) && at > t.at) {
    t.at = at;
    t.values.push(value);
    if (t.values.length > n) t.values.shift();
  }
  return t.values;
}
