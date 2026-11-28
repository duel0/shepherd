import type { GroupResult, MonitorState, PlanState, Proposal, SimEvent, Task } from "@shepherd/shared";
import { buildReviewBrief } from "./review-brief";

export interface ReviewEntry {
  id: number;
  t: number;
  recordedT: number;
  kind: "event" | "proposal" | "decision" | "execution" | "task";
  title: string;
  detail?: string[];
  vehicle?: string;
  proposalId?: string;
  changeId?: string;
  taskId?: string;
  sourceEventId?: number;
  orderState?: "confirmed" | "rejected";
  requestId?: string;
}
export interface ReviewInput {
  session: string;
  scenario: { id: string; name: string; start: string };
  t: number;
  events: SimEvent[];
  plan: PlanState;
  monitor: MonitorState;
}
export type AfterActionSnapshot = ReturnType<AfterActionArchive["snapshot"]>;

/** Session-local, read-only audit of received information; no simulation reference.
 * Retains history independently of the live UI's last-50 events / last-30 plans.
 */
export class AfterActionArchive {
  private session = "";
  private entries: ReviewEntry[] = [];
  private proposals = new Map<string, Proposal>();
  private seenProposals = new Set<string>();
  private proposalSignatures = new Map<string, string>();
  private changes = new Map<string, { decision: string; execution: string }>();
  private tasks = new Map<string, Task>();
  private eventCursor = 0;
  private sequence = 0;
  private droppedEntries = 0;
  private droppedProposals = 0;
  private startedT = 0;
  constructor(private entryLimit = 10_000, private proposalLimit = 1000) {
    if (!Number.isInteger(entryLimit) || entryLimit < 1 || !Number.isInteger(proposalLimit) || proposalLimit < 1) throw new Error("Positive archive limits required");
  }

  capture(input: ReviewInput): void {
    if (input.session !== this.session) {
      this.session = input.session;
      this.entries = []; this.proposals.clear(); this.seenProposals.clear(); this.proposalSignatures.clear(); this.changes.clear(); this.tasks.clear();
      this.eventCursor = 0; this.sequence = 0; this.droppedEntries = 0; this.droppedProposals = 0; this.startedT = input.t;
    }
    const append = (entry: Omit<ReviewEntry, "id" | "recordedT">) => {
      this.entries.push({ ...entry, id: ++this.sequence, recordedT: input.t });
      if (this.entries.length > this.entryLimit) { this.entries.shift(); this.droppedEntries++; }
    };
    // Source event IDs are monotonic within a session, including excluded events.
    for (const event of input.events) {
      if (event.id <= this.eventCursor) continue;
      this.eventCursor = event.id;
      if (event.source === "simulation") continue;
      append({ kind: "event", t: event.t, title: event.text, vehicle: event.vehicle, sourceEventId: event.id });
    }
    const activeProposals = new Set(input.plan.proposals.map((p) => p.id));
    const activeChanges = new Set<string>();
    for (const proposal of input.plan.proposals) {
      const seen = this.seenProposals.has(proposal.id);
      if (!seen) append({
        kind: "proposal", t: proposal.createdT, title: `${proposal.label}: ${proposal.changes.length} proposed changes`, proposalId: proposal.id,
        detail: proposal.issues.flatMap((issue) => [issue.problem, issue.cause, issue.solution]),
      });
      this.seenProposals.add(proposal.id);
      const signature = JSON.stringify([proposal.solveMs, proposal.search, proposal.changes.map((c) =>
        [c.id, c.status, c.title, c.decidedT, c.decidedBy, c.execution, c.progress])]);
      if ((!seen || this.proposals.has(proposal.id)) && this.proposalSignatures.get(proposal.id) !== signature) {
        this.proposals.set(proposal.id, structuredClone(proposal));
        this.proposalSignatures.set(proposal.id, signature);
      }
      for (const change of proposal.changes) {
        const key = `${proposal.id}/${change.id}`;
        activeChanges.add(key);
        const previous = this.changes.get(key);
        const decision = `${change.status}/${change.decidedBy ?? ""}`;
        if (previous?.decision !== decision && ["approved", "rejected", "overridden"].includes(change.status)) append({
          kind: "decision", t: change.decidedT ?? input.t, title: `${change.decidedBy === "shepherd" ? "SHEPHERD" : "Operator"} ${change.status}: ${change.title}`,
          vehicle: change.vehicle, proposalId: proposal.id, changeId: change.id, taskId: change.task,
        });
        const execution = change.execution ? JSON.stringify([change.execution.state, change.execution.detail, change.progress]) : "";
        if (execution && previous?.execution !== execution) append({
          kind: "execution", t: input.t, title: `${change.vehicle}: ${change.execution!.state}`,
          detail: [change.title, change.execution!.detail ?? change.progress?.text ?? "No observed completion yet"],
          vehicle: change.vehicle, proposalId: proposal.id, changeId: change.id, taskId: change.task,
        });
        this.changes.set(key, { decision, execution });
      }
    }
    while (this.proposals.size > this.proposalLimit) {
      const oldest = this.proposals.keys().next().value!;
      this.proposals.delete(oldest); this.droppedProposals++;
      this.proposalSignatures.delete(oldest);
    }
    for (const id of this.seenProposals) if (!activeProposals.has(id) && !this.proposals.has(id)) this.seenProposals.delete(id);
    const retainedChanges = new Set([...this.proposals.values()].flatMap((p) => p.changes.map((c) => `${p.id}/${c.id}`)));
    for (const key of this.changes.keys()) if (!activeChanges.has(key) && !retainedChanges.has(key)) this.changes.delete(key);
    for (const task of input.plan.tasks) {
      const previous = this.tasks.get(task.id);
      if (!previous || previous.status !== task.status || previous.assignee !== task.assignee) append({
        kind: "task", t: task.status === "done" ? task.doneT ?? input.t : input.t,
        title: `${task.label}: ${task.status}${task.assignee ? ` (${task.assignee})` : ""}`, taskId: task.id, vehicle: task.assignee ?? undefined,
      });
      this.tasks.set(task.id, structuredClone(task));
    }
  }

  recordGroup(result: GroupResult, t: number) {
    if (this.entries.some((entry) => entry.requestId === result.requestId)) return;
    for (const item of result.results) {
      this.entries.push({ id: ++this.sequence, t, recordedT: t, kind: "execution", title: `${item.vehicle}: ${item.state}`,
        vehicle: item.vehicle, taskId: item.task, requestId: result.requestId, orderState: item.state,
        detail: [result.action === "rtb" ? "Operator ordered return to base" : "Operator assigned a delivery", item.detail] });
      if (this.entries.length > this.entryLimit) { this.entries.shift(); this.droppedEntries++; }
    }
  }

  groupCounts(session = this.session) {
    const counts = { confirmed: 0, rejected: 0 };
    if (session !== this.session) return counts;
    for (const entry of this.entries) if (entry.requestId && entry.orderState) counts[entry.orderState]++;
    return counts;
  }

  snapshot(input: ReviewInput) {
    this.capture(input);
    const proposals = [...this.proposals.values()];
    const deliveries = [...this.tasks.values()].filter((task) => task.type === "deliver");
    const completed = deliveries.filter((task) => task.status === "done");
    const deadlineCompleted = completed.filter((task) => task.deadline !== undefined);
    const changes = proposals.flatMap((proposal) => proposal.changes);
    const groupOrders = this.groupCounts();
    const snapshot = structuredClone({
      schema: "shepherd.after-action/v1", session: this.session, scenario: input.scenario, t: input.t, startedT: this.startedT,
      retention: { entryLimit: this.entryLimit, proposalLimit: this.proposalLimit, droppedEntries: this.droppedEntries, droppedProposals: this.droppedProposals },
      entries: [...this.entries].sort((a, b) => a.t - b.t || a.id - b.id),
      proposals, tasks: [...this.tasks.values()], monitor: input.monitor,
      ...(input.plan.coordination ? { coordination: input.plan.coordination } : {}),
      // A renderer can use the same raw tasks, proposals and anomalies as Cemre's
      // scoreboard. Explicit denominators avoid treating no-deadline tasks as late.
      summary: {
        deliveries: deliveries.length, completed: completed.length,
        completedWithDeadline: deadlineCompleted.length,
        onTime: deadlineCompleted.filter((task) => task.doneT !== undefined && task.doneT <= task.deadline!).length,
        late: deadlineCompleted.filter((task) => task.doneT !== undefined && task.doneT > task.deadline!).length,
        completedWithoutDeadline: completed.filter((task) => task.deadline === undefined).length,
        unknownCompletionTime: completed.filter((task) => task.doneT === undefined).length,
        approvedByOperator: changes.filter((change) => change.status === "approved" && change.decidedBy !== "shepherd").length + groupOrders.confirmed,
        operatorGroupOrders: groupOrders.confirmed + groupOrders.rejected,
        operatorGroupAccepted: groupOrders.confirmed,
        operatorGroupRejected: groupOrders.rejected,
        approvedByShepherd: changes.filter((change) => change.status === "approved" && change.decidedBy === "shepherd").length,
        averageProposalSolveMs: proposals.length ? proposals.reduce((sum, proposal) => sum + proposal.solveMs, 0) / proposals.length : null,
      },
    });
    return { ...snapshot, brief: buildReviewBrief(snapshot) };
  }
}
