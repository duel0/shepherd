import type { ClientMessage, PlanState } from "@shepherd/shared";
import type { FleetCoordination } from "./coordination";
type Decision = Extract<ClientMessage, { type: "decide" }>;
export class CoordinatedApprovals {
  private waiting = new Map<string, { actor: string; revision: number; stamp: string; task?: string; message: Decision }>();
  disconnect(actor: string) { for (const [id, item] of this.waiting) if (item.actor === actor) this.waiting.delete(id); }
  view(plan: PlanState): PlanState {
    const all = plan.proposals.flatMap((p) => p.changes);
    return { ...plan, proposals: plan.proposals.map((p) => ({ ...p, changes: p.changes.map((c) => {
      const consent = this.waiting.get(c.id);
      if (!consent) return c;
      return { ...c, consent: { actor: consent.actor, waitingFor: (c.dependsOn ?? []).filter((d) => {
        const parent = all.find((p) => p.id === d.change);
        return d.state === "completed" ? parent?.execution?.state !== "completed" : !["confirmed", "completed"].includes(parent?.execution?.state ?? "");
      }).map((d) => `${d.change}: ${d.state}`) } };
    }) })) };
  }
  stage(actor: string, message: Extract<ClientMessage, { type: "decide" | "decide-issue" | "approve-all" }>, plan: PlanState, fleet: FleetCoordination) {
    const proposal = plan.proposals.find((p) => p.id === message.proposalId);
    if (!proposal) throw new Error("Proposal expired");
    const changes = proposal.changes.filter((c) => c.status === "pending" && (message.type === "approve-all" || (message.type === "decide" ? c.id === message.changeId : proposal.issues.find((i) => i.id === message.issueId)?.changeIds.includes(c.id))));
    let count = 0;
    for (const c of changes) {
      const vehicle = message.type === "decide" ? message.alternative ?? c.vehicle : c.vehicle;
      if (fleet.control(vehicle).controller !== actor || (c.task && fleet.mission(c.task).operator !== actor)) continue;
      const decision: Decision = { type: "decide", proposalId: proposal.id, changeId: c.id, action: message.type === "approve-all" ? "approve" : message.action,
        ...(message.type === "decide" ? { alternative: message.alternative, override: message.override } : message.type === "decide-issue" ? { override: message.override } : {}) };
      this.waiting.set(c.id, { actor, revision: fleet.control(vehicle).revision, stamp: fleet.decisionStamp(vehicle, c.task), task: c.task, message: decision }); count++;
      fleet.audit(actor, "action-consent", decision.action, vehicle, c.task);
    }
    if (!count) throw new Error("No pending actions under your control. Request a loan for another operator's vehicle.");
  }
  ready(plan: PlanState, fleet: FleetCoordination) {
    const result: { message: Decision; actor: string; grants: { vehicle: string; task?: string; stamp: string }[] }[] = [];
    const all = plan.proposals.flatMap((p) => p.changes);
    for (const [id, item] of this.waiting) {
      const c = all.find((c) => c.id === id), vehicle = item.message.alternative ?? c?.vehicle;
      if (!c || !vehicle || c.status !== "pending") { this.waiting.delete(id); continue; }
      const control = fleet.control(vehicle);
      if (control.controller !== item.actor || control.revision !== item.revision || fleet.decisionStamp(vehicle, item.task) !== item.stamp || (c.task && fleet.mission(c.task).operator !== item.actor)) {
        this.waiting.delete(id); fleet.audit(item.actor, "action-consent-stale", "Control or mission responsibility changed", vehicle, c.task); continue;
      }
      if (!fleet.online(item.actor)) continue;
      if (item.message.action === "approve" && c.dependsOn?.some((d) => {
        const parent = all.find((p) => p.id === d.change);
        return !parent || !(d.state === "completed" ? parent.execution?.state === "completed" : ["confirmed", "completed"].includes(parent.execution?.state ?? ""));
      })) continue;
      result.push({ message: item.message, actor: item.actor, grants: [{ vehicle, task: item.task, stamp: item.stamp }] }); this.waiting.delete(id);
    }
    return result;
  }
}
