/** Wall-clock freshness: simulation pause and speed must not affect transport health. */
export const STALE_AFTER_MS = 5_000;

export function connectionState(connected: boolean, lastTickAt: number | null, now: number) {
  if (!connected) return "disconnected";
  if (lastTickAt === null) return "waiting";
  return now - lastTickAt >= STALE_AFTER_MS ? "stale" : "live";
}
