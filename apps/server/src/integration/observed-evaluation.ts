import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import type { ObservedFrame } from "../sim";
import { PlannerHost } from "../planner-host";
import type { PlannerRequest } from "../planner-protocol";

const variants: { name: string; evaluation: NonNullable<PlannerRequest["evaluation"]>; searchBudget?: PlannerRequest["searchBudget"] }[] = [
  { name: "priority-rule", evaluation: { strategy: "priority-rule", objective: "ranked" } },
  { name: "greedy", evaluation: { strategy: "greedy", objective: "ranked" } },
  { name: "cost-only objective", evaluation: { strategy: "optimal", objective: "cost-only" } },
  { name: "ranked exact", evaluation: { strategy: "optimal", objective: "ranked" } },
  { name: "ranked budgeted", evaluation: { strategy: "optimal", objective: "ranked" }, searchBudget: { milliseconds: 100, maxNodes: 10000 } },
];

/** Fresh real workers receive the same serialized observations. They never receive
 * the authoritative world and cannot execute commands during comparison.
 */
export async function compareObservedFrame(frame: ObservedFrame) {
  const serialized = JSON.stringify(frame);
  const frameSha256 = createHash("sha256").update(serialized).digest("hex");
  const rows = [];
  for (const variant of variants) {
    const host = new PlannerHost(10000);
    try {
      const input = JSON.parse(serialized) as ObservedFrame;
      const start = performance.now();
      const reply = await host.request({ frame: input, triggers: ["frozen observation comparison"], evaluation: variant.evaluation, searchBudget: variant.searchBudget });
      const workerMs = performance.now() - start;
      assert.equal(reply.intents.length, 0, "comparison must never dispatch commands");
      const proposal = reply.plan.proposals.at(-1);
      const assignments = proposal?.changes.filter((c) => ["assign", "queue", "search"].includes(c.kind)) ?? [];
      rows.push({ strategy: variant.name, frameSha256, workerMs, solveMs: proposal?.solveMs ?? null,
        quality: proposal?.search.quality ?? "no proposal", objective: proposal?.search.objective ?? null,
        proposedTasks: assignments.length,
        assignments: assignments.map((c) => ({ vehicle: c.vehicle, task: c.task, kind: c.kind, etaS: c.etaS })),
      });
    } finally { host.close(); }
  }
  assert.equal(JSON.stringify(frame), serialized, "comparison must not mutate its source observations");
  return { t: frame.t, frameSha256, rows };
}
