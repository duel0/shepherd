// "Green only when it gets better": remembers when a vehicle's state goes from warning/critical back to normal,
// so the UI can show green for a few seconds and then return to neutral.
type Lvl = "ok" | "warn" | "crit";
const last = new Map<string, Lvl>();
const since = new Map<string, number>();
export const RECOVERED_MS = 8000;

/** True for RECOVERED_MS after `key` went from warn/crit to ok. Call on every render with the current level. */
export function recovered(key: string, level: Lvl): boolean {
  const prev = last.get(key);
  if (prev && prev !== "ok" && level === "ok") since.set(key, performance.now());
  last.set(key, level);
  const t = since.get(key);
  return t !== undefined && performance.now() - t < RECOVERED_MS;
}
