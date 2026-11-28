import type { Proposal } from "@shepherd/shared";

/** One outcome per vehicle, matching the proposal-change counting convention. */
export function decisionCounts(proposals: Proposal[], groupOrders = 0) {
  const decided = proposals.flatMap((p) => p.changes).filter((c) => c.decidedBy);
  const byOperator = decided.filter((c) => c.decidedBy === "operator").length + groupOrders;
  const byShepherd = decided.filter((c) => c.decidedBy === "shepherd").length;
  return { total: byOperator + byShepherd, byOperator, byShepherd };
}
