import type { ObservedFrame } from "../sim";

/** Additional event-driven checks using only the detached operator picture.
 * Triggers request a fresh proposal; they never authorize commands.
 */
export class ObservedReplanPolicy {
  private initialized = false;
  private free = new Set<string>();
  private threatened = new Set<string>();
  constructor(private deliveryServiceSeconds = 120, private decisionLeadSeconds = 60) {}

  update(frame: ObservedFrame): string[] {
    const reasons: string[] = [];
    const free = new Set(frame.vehicles.filter((v) => v.report.contact && !v.depleted && !v.destroyed && v.recoveryAt === undefined
      && v.report.energy >= 0.05 && !v.report.faults.includes("motor") && v.report.taskId === null
      && ["holding", "landed", "arrived"].includes(v.report.status)).map((v) => v.spec.id));
    if (this.initialized) for (const id of free) if (!this.free.has(id)) reasons.push(`resource freed: ${id} is available for reassessment`);
    const threatened = new Set<string>();
    for (const task of frame.tasks) {
      if (task.type !== "deliver" || task.deadline === undefined || task.status === "done" || task.status === "failed") continue;
      const v = frame.vehicles.find((candidate) => candidate.spec.id === task.assignee);
      let completion: number | undefined;
      if (v?.report.contact && v.report.taskId === task.id) {
        if (v.mode.kind === "drive" && v.mode.leg.action === "deliver" && Number.isFinite(v.report.etaS)) completion = frame.t + v.report.etaS! + this.deliveryServiceSeconds;
        if (v.mode.kind === "dwell" && v.mode.action === "deliver") completion = v.mode.untilT;
      }
      const atRisk = completion !== undefined ? completion > task.deadline
        : task.status === "pending" && frame.t >= task.deadline - this.decisionLeadSeconds;
      if (atRisk) {
        threatened.add(task.id);
        if (!this.threatened.has(task.id)) reasons.push(completion !== undefined
          ? `deadline threatened: ${task.id} observed completion estimate exceeds deadline`
          : `deadline approaching: ${task.id} has no assignment`);
      }
    }
    this.initialized = true; this.free = free; this.threatened = threatened;
    return reasons;
  }
}
