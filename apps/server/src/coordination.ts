import { randomUUID } from "node:crypto";
import { DEMO_PRINCIPALS, type CoordinationState, type CoordinationMessage, type FleetLoan, type LoanAssessment } from "@shepherd/shared";
import type { ObservedFrame } from "./sim";
import type { Intent } from "./planner-protocol";

const actionable = (loan: FleetLoan) => ["requested", "approved", "active"].includes(loan.status);
/** Authoritative game permissions. Demo identities are deliberately not authentication. */
export class FleetCoordination {
  private data: CoordinationState = { mode: "multi-demo", revision: 0, operators: DEMO_PRINCIPALS.map((p) => ({ ...p, connected: false })), controls: [], missions: [], loans: [], audit: [] };
  private presence = new Map<string, number>();
  private requests = new Map<string, { signature: string; result: unknown }>();
  constructor(private frame: () => ObservedFrame, private wallNow: () => number = Date.now, private approvalMs = 120000) { this.sync(); }
  state() { this.sync(); return structuredClone(this.data); }
  get revision() { return this.data.revision; }
  decisionStamp(vehicle: string, task?: string) {
    const frame = this.frame(), v = frame.vehicles.find((v) => v.spec.id === vehicle), c = this.control(vehicle);
    const mission = task ? this.mission(task) : undefined, work = task ? frame.tasks.find((t) => t.id === task) : undefined;
    return JSON.stringify([c.controller, c.revision, v?.epoch, v?.report.taskId, v?.queued, mission?.revision, work?.priority, work?.assignee, work?.status]);
  }
  loan(id: string) { const loan = this.data.loans.find((l) => l.id === id); if (!loan) throw new Error("Unknown loan"); return loan; }
  control(id: string) { const value = this.data.controls.find((c) => c.vehicle === id); if (!value) throw new Error("Unknown vehicle"); return value; }
  mission(id: string) { this.sync(); const value = this.data.missions.find((m) => m.task === id); if (!value) throw new Error("Unknown mission"); return value; }
  private operator(id: string) { if (!["operator-a", "operator-b", "supervisor"].includes(id)) throw new Error("Select a valid operator"); }
  connected(id: string, delta: 1 | -1) {
    this.presence.set(id, Math.max(0, (this.presence.get(id) ?? 0) + delta));
    for (const op of this.data.operators) op.connected = (this.presence.get(op.id) ?? 0) > 0;
    if (delta === -1 && !this.online(id)) for (const loan of this.data.loans.filter((l) => ["requested", "approved"].includes(l.status) && [l.owner, l.borrower].includes(id)))
      this.end(loan, "stale", "server", "A party disconnected; fresh consent is required");
  }
  online(id: string) { return (this.presence.get(id) ?? 0) > 0; }
  private sync() {
    const frame = this.frame();
    for (const v of frame.vehicles) if (!this.data.controls.some((c) => c.vehicle === v.spec.id)) this.data.controls.push({ vehicle: v.spec.id, owner: null, controller: "supervisor", revision: 0 });
    for (const t of frame.tasks) if (!this.data.missions.some((m) => m.task === t.id)) this.data.missions.push({ task: t.id,
      operator: t.assignee ? this.control(t.assignee).controller : "supervisor", revision: 0 });
  }
  audit(actor: string, action: string, reason: string, vehicle?: string, task?: string, loan?: string, from?: string, to?: string) {
    this.data.audit.push({ id: this.data.audit.length + 1, at: new Date(this.wallNow()).toISOString(), t: this.frame().t, actor, action, reason, vehicle, task, loan, from, to });
  }
  private changed() { this.data.revision++; }
  once<T>(actor: string, requestId: string, payload: unknown, apply: () => T): T {
    const key = `${actor}:${requestId}`, signature = JSON.stringify(payload), previous = this.requests.get(key);
    if (previous) { if (previous.signature !== signature) throw new Error("Request identifier reused with different data"); return structuredClone(previous.result) as T; }
    if (this.requests.size > 5000) throw new Error("Request history limit reached; reset the exercise before issuing more coordination requests");
    const result = apply(); this.requests.set(key, { signature, result: structuredClone(result) });
    return result;
  }
  replay(actor: string, requestId: string, payload: unknown) {
    const previous = this.requests.get(`${actor}:${requestId}`);
    if (!previous) return false;
    if (previous.signature !== JSON.stringify(payload)) throw new Error("Request identifier reused with different data");
    return true;
  }
  assign(actor: string, message: Extract<CoordinationMessage, { type: "assign-control" | "assign-mission" }>) {
    if (actor !== "supervisor") throw new Error("Only the supervisor can assign responsibility");
    if (message.type === "assign-control") {
      if (message.operator !== null) this.operator(message.operator);
      const c = this.control(message.vehicle);
      if (c.revision !== message.revision) throw new Error("Vehicle assignment changed; review again");
      if (this.data.loans.some((l) => l.vehicle === c.vehicle && l.status === "active")) throw new Error("Return the active loan before changing ownership");
      for (const l of this.data.loans.filter((l) => l.vehicle === c.vehicle && actionable(l))) this.end(l, "stale", actor, "Ownership changed");
      const from = c.owner ?? "supervisor"; c.owner = message.operator; c.controller = message.operator ?? "supervisor"; c.revision++;
      this.audit(actor, "assignment", message.reason, c.vehicle, undefined, undefined, from, c.controller);
      for (const t of this.frame().tasks.filter((t) => t.assignee === c.vehicle && t.createdT === 0)) {
        const m = this.mission(t.id); m.operator = c.controller; m.revision++;
      }
    } else {
      this.operator(message.operator); const m = this.mission(message.task);
      if (m.revision !== message.revision) throw new Error("Mission responsibility changed; review again");
      if (this.data.loans.some((l) => l.task === m.task && l.status === "active")) throw new Error("Return the active loan before transferring its mission");
      for (const l of this.data.loans.filter((l) => l.task === m.task && actionable(l))) this.end(l, "stale", actor, "Mission responsibility changed");
      const from = m.operator; m.operator = message.operator; m.revision++;
      this.audit(actor, "mission-assignment", message.reason, undefined, m.task, undefined, from, m.operator);
    }
    this.changed();
  }
  eligible(actor: string, vehicle: string, taskId: string) {
    this.operator(actor); const frame = this.frame(), c = this.control(vehicle), m = this.mission(taskId);
    const task = frame.tasks.find((t) => t.id === taskId), v = frame.vehicles.find((v) => v.spec.id === vehicle);
    if (!task || !v || ![1, 2].includes(task.priority) || ["done", "failed"].includes(task.status)) throw new Error("Loans require an open P1 or P2 mission");
    if (m.operator !== actor) throw new Error("The mission belongs to another operator");
    if (c.controller === actor || c.controller !== (c.owner ?? "supervisor")) throw new Error("Vehicle already controlled by you or on loan");
    if (!v.report.contact) throw new Error("No current vehicle contact");
    const current = frame.tasks.find((t) => t.id === v.report.taskId);
    if (current && current.id !== taskId && (current.priority <= task.priority || current.type === "relay")) throw new Error("Cannot interrupt an equal/higher-priority mission or an active relay");
    if (v.queued) throw new Error("Vehicle has an agreed queued mission; release it before a loan");
    return { c, m, task, v };
  }
  request(actor: string, message: Extract<CoordinationMessage, { type: "request-loan" }>, assessment: LoanAssessment) {
    if (message.revision !== this.revision) throw new Error("Coordination changed; review and request again");
    const { c, m } = this.eligible(actor, message.vehicle, message.task);
    if (!assessment.feasible || !assessment.significant) throw new Error(assessment.reason || "No significant urgent-mission benefit found");
    if (message.purpose === "mission" && assessment.etaS !== undefined && assessment.etaS > message.durationS) throw new Error("Requested duration is shorter than the estimated mission");
    if (this.data.loans.filter((l) => actionable(l)).length >= 200) throw new Error("Too many pending loans; resolve existing requests");
    const loan: FleetLoan = { id: randomUUID(), revision: 0, vehicle: c.vehicle, task: message.task, purpose: message.purpose,
      owner: c.owner ?? "supervisor", borrower: actor, controlRevision: c.revision, missionRevision: m.revision,
      status: "requested", accepted: [actor], reason: message.reason, assessment, requestedAt: this.wallNow(), expiresAt: this.wallNow() + this.approvalMs,
      durationS: message.durationS };
    this.data.loans.push(loan); this.changed(); this.audit(actor, "loan-request", message.reason, c.vehicle, loan.task, loan.id);
    return structuredClone(loan);
  }
  decide(actor: string, message: Extract<CoordinationMessage, { type: "decide-loan" }>) {
    this.update(); const loan = this.data.loans.find((l) => l.id === message.loan);
    if (!loan || loan.revision !== message.revision) throw new Error("Loan changed; review the current version");
    if (![loan.owner, loan.borrower, "supervisor"].includes(actor)) throw new Error("Not a party to this loan");
    if (message.action === "return") {
      if (loan.status !== "active") throw new Error("Loan is not active");
      this.end(loan, "returned", actor, message.reason); return;
    }
    if (!["requested", "approved"].includes(loan.status)) throw new Error("Loan no longer awaiting consent");
    if (message.action === "accept") {
      if (![loan.owner, loan.borrower].includes(actor)) throw new Error("Supervisor cannot substitute for a party's consent");
      if (!loan.accepted.includes(actor)) { loan.accepted.push(actor); loan.revision++; this.changed(); }
      if ([loan.owner, loan.borrower].every((id) => loan.accepted.includes(id))) loan.status = "approved";
      this.audit(actor, "loan-consent", message.reason, loan.vehicle, loan.task, loan.id);
    } else this.end(loan, message.action === "reject" ? "rejected" : "cancelled", actor, message.reason);
  }
  canActivate(loan: FleetLoan, assessment: LoanAssessment) {
    this.update();
    if (loan.status !== "approved" || ![loan.owner, loan.borrower].every((id) => this.online(id))) throw new Error("Both consenting operators must be connected to activate");
    const { c, m } = this.eligible(loan.borrower, loan.vehicle, loan.task);
    if (c.revision !== loan.controlRevision || m.revision !== loan.missionRevision || assessment.fingerprint !== loan.assessment.fingerprint
      || !assessment.feasible || !assessment.significant) throw new Error("Loan conditions changed; request new consent");
    if (loan.purpose === "mission" && assessment.etaS !== undefined && assessment.etaS > loan.durationS) throw new Error("Loan duration is shorter than the estimated mission; request a longer loan");
  }
  activate(loan: FleetLoan, assessment: LoanAssessment) {
    const c = this.control(loan.vehicle); c.controller = loan.borrower; c.revision++;
    loan.status = "active"; loan.revision++; loan.startedT = this.frame().t; loan.untilT = this.frame().t + loan.durationS; loan.assessment = assessment;
    this.changed(); this.audit(loan.borrower, "loan-transfer", loan.reason, loan.vehicle, loan.task, loan.id, loan.owner, loan.borrower);
    for (const other of this.data.loans.filter((l) => l.id !== loan.id && l.vehicle === loan.vehicle && ["requested", "approved"].includes(l.status))) this.end(other, "stale", "server", "Another loan acquired control");
  }
  invalidate(loan: FleetLoan, reason: string) { if (["requested", "approved"].includes(loan.status)) this.end(loan, "stale", "server", reason); }
  private end(loan: FleetLoan, status: FleetLoan["status"], actor: string, reason: string) {
    if (loan.status === "active") { const c = this.control(loan.vehicle); c.controller = c.owner ?? "supervisor"; c.revision++; }
    loan.status = status; loan.revision++; loan.outcome = reason; loan.endedT = this.frame().t; this.changed();
    this.audit(actor, status === "returned" ? "loan-return" : `loan-${status}`, reason, loan.vehicle, loan.task, loan.id, loan.borrower, loan.owner);
  }
  update() {
    this.sync(); const frame = this.frame();
    for (const loan of this.data.loans.filter(actionable)) {
      const task = frame.tasks.find((t) => t.id === loan.task);
      if (loan.status === "active") {
        const interrupted = loan.purpose === "mission" && task?.assignee !== loan.vehicle;
        if (!task || ["done", "failed"].includes(task.status) || interrupted || frame.t >= loan.untilT!) this.end(loan, "returned", "server", task?.status === "done" ? "Mission completion observed" : task?.status === "failed" ? "Mission failed" : !task ? "Mission removed" : interrupted ? "Mission interrupted or cancelled" : "Loan duration elapsed");
      } else if (this.wallNow() >= loan.expiresAt) this.end(loan, "expired", "server", "Consent window expired");
      else if (!task || ["done", "failed"].includes(task.status)) this.end(loan, "stale", "server", "Mission no longer open");
    }
  }
  authorize(actor: string, intents: Intent[]) {
    this.operator(actor);
    if (!this.online(actor)) throw new Error("Operator disconnected; no new orders sent");
    for (const intent of intents) {
      const c = this.control(intent.vehicle);
      if (c.controller !== actor) throw new Error(`${intent.vehicle}: another operator has control`);
      if ("task" in intent && this.mission(intent.task).operator !== actor) throw new Error("Mission belongs to another operator");
      const lease = this.data.loans.find((l) => l.vehicle === intent.vehicle && l.status === "active");
      if (lease && !(intent.kind === "rtb" || intent.kind === "recovery" || ("task" in intent && intent.task === lease.task))) throw new Error("Loan permits only its agreed mission or a safety return");
      if (lease && intent.kind === "queue") throw new Error("Cannot queue another mission on a loaned vehicle");
      if ("task" in intent && intent.kind !== "queue") {
        const frame = this.frame(), v = frame.vehicles.find((v) => v.spec.id === intent.vehicle)!;
        const old = frame.tasks.find((t) => t.id === v.report.taskId), next = frame.tasks.find((t) => t.id === intent.task);
        if (old && next && old.id !== next.id && old.priority <= next.priority) throw new Error("Equal/higher-priority mission is protected");
      }
    }
  }
}
