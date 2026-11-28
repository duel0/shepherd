import type { AfterActionSnapshot, ReviewEntry } from "../../server/src/integration/after-action";

export type { AfterActionSnapshot, ReviewEntry };
export type ReviewFilter = "all" | ReviewEntry["kind"];

export function reviewEntries(snapshot: AfterActionSnapshot, filter: ReviewFilter, page: number, pageSize = 40) {
  const entries = snapshot.entries.filter((entry) => filter === "all" || entry.kind === filter);
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  const current = Math.max(0, Math.min(page, pages - 1));
  return { entries: entries.slice(current * pageSize, (current + 1) * pageSize), page: current, pages, total: entries.length };
}

/** Session binding prevents a late HTTP reply from restoring pre-reset history. */
export function isCurrentReview(value: unknown, session: string): value is AfterActionSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<AfterActionSnapshot>;
  return v.schema === "shepherd.after-action/v1" && v.session === session
    && Array.isArray(v.entries) && Array.isArray(v.tasks) && Array.isArray(v.proposals)
    && !!v.retention && !!v.scenario && !!v.monitor && typeof v.t === "number";
}
