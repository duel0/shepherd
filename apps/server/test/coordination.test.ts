import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "../src/world";
import { FleetCoordination } from "../src/coordination";
import { CoordinatedApprovals } from "../src/coordination-approvals";
import { Planner } from "../src/planner";
import type { LoanAssessment, PlanState, Task } from "@shepherd/shared";

function setup() {
  const { sim } = createWorld(); const frame = sim.observedFrame(); let wall = 1000;
  const fleet = new FleetCoordination(() => frame, () => wall, 100);
  for (const op of ["operator-a", "operator-b", "supervisor"]) fleet.connected(op, 1);
  fleet.assign("supervisor", { type: "assign-control", requestId: "assign", vehicle: "ROVER-6", operator: "operator-b", revision: 0, reason: "Test fleet" });
  const task: Task = { id: "URGENT", type: "deliver", priority: 1, label: "Urgent supplies", status: "pending", assignee: null,
    cargo: { kind: "medical", kg: 100 }, from: "FSP", to: "COY1", createdT: 1, completion: "Delivered" };
  frame.tasks.push(task); fleet.mission(task.id);
  fleet.assign("supervisor", { type: "assign-mission", requestId: "mission", task: task.id, operator: "operator-a", revision: 0, reason: "A's task" });
  const assessment: LoanAssessment = { feasible: true, significant: true, reason: "Own fleet cannot serve", etaS: 100, impact: "Loses reserve", fingerprint: "same" };
  const request = () => ({ type: "request-loan" as const, requestId: "request", vehicle: "ROVER-6", task: task.id, purpose: "mission" as const, durationS: 300, reason: "Urgent", revision: fleet.revision });
  return { sim, frame, fleet, task, assessment, request, advanceWall: () => wall += 200 };
}
test("exclusive loan control requires both parties; return changes authority without moving the vehicle", () => {
  const { frame, fleet, assessment, request } = setup();
  const loan = fleet.request("operator-a", request(), assessment);
  assert.equal(fleet.control(loan.vehicle).controller, "operator-b");
  assert.throws(() => fleet.canActivate(fleet.loan(loan.id), assessment), /Both consenting/);
  fleet.decide("operator-b", { type: "decide-loan", requestId: "consent", loan: loan.id, revision: 0, action: "accept", reason: "Consent" });
  const active = fleet.loan(loan.id); fleet.canActivate(active, assessment); fleet.activate(active, assessment);
  const assigned = frame.tasks.find((t) => t.id === loan.task)!; assigned.assignee = loan.vehicle; assigned.status = "assigned";
  fleet.authorize("operator-a", [{ kind: "assign", vehicle: loan.vehicle, task: loan.task, factors: [] }]);
  assert.throws(() => fleet.authorize("operator-b", [{ kind: "rtb", vehicle: loan.vehicle, reason: "Old owner" }]), /another operator/);
  const before = structuredClone(frame.vehicles);
  fleet.decide("operator-b", { type: "decide-loan", requestId: "revoke", loan: loan.id, revision: active.revision, action: "return", reason: "Recall" });
  assert.equal(fleet.control(loan.vehicle).controller, "operator-b"); assert.deepEqual(frame.vehicles, before);
  assert.ok(fleet.state().audit.some((e) => e.action === "loan-return" && e.actor === "operator-b"));
});
test("concurrent loans do not reserve vehicles; first activation invalidates competing requests", () => {
  const { fleet, assessment, request } = setup();
  const one = fleet.request("operator-a", request(), assessment), two = fleet.request("operator-a", { ...request(), requestId: "second" }, assessment);
  for (const loan of [one, two]) fleet.decide("operator-b", { type: "decide-loan", requestId: loan.id, loan: loan.id, revision: 0, action: "accept", reason: "Consent" });
  assert.equal(fleet.control(one.vehicle).controller, "operator-b");
  fleet.canActivate(fleet.loan(one.id), assessment); fleet.activate(fleet.loan(one.id), assessment);
  assert.equal(fleet.loan(two.id).status, "stale"); assert.throws(() => fleet.canActivate(fleet.loan(two.id), assessment));
});
test("duplicates are idempotent and altered request IDs, unauthorized assignments and stale consents fail", () => {
  const { fleet, assessment, request } = setup(); const payload = request();
  const first = fleet.once("operator-a", payload.requestId, payload, () => fleet.request("operator-a", payload, assessment));
  assert.deepEqual(fleet.once("operator-a", payload.requestId, payload, () => { throw new Error("duplicate ran"); }), first);
  assert.throws(() => fleet.once("operator-a", payload.requestId, { ...payload, reason: "changed" }, () => null), /reused/);
  assert.throws(() => fleet.assign("operator-a", { type: "assign-control", requestId: "bad", vehicle: "ROVER-6", operator: "operator-a", revision: 1, reason: "Steal" }), /supervisor/);
  fleet.assign("supervisor", { type: "assign-control", requestId: "transfer", vehicle: "ROVER-6", operator: "operator-a", revision: 1, reason: "Transfer" });
  assert.equal(fleet.loan(first.id).status, "stale");
  assert.throws(() => fleet.decide("operator-b", { type: "decide-loan", requestId: "old", loan: first.id, revision: 0, action: "accept", reason: "Old consent" }), /changed/);
});
test("expiry, disconnection, mission completion and changed feasibility are handled explicitly", () => {
  let s = setup(); let loan = s.fleet.request("operator-a", s.request(), s.assessment);
  s.advanceWall(); s.fleet.update(); assert.equal(s.fleet.loan(loan.id).status, "expired");
  s = setup(); loan = s.fleet.request("operator-a", s.request(), s.assessment);
  s.fleet.decide("operator-b", { type: "decide-loan", requestId: "yes", loan: loan.id, revision: 0, action: "accept", reason: "Yes" });
  s.fleet.connected("operator-b", -1); assert.throws(() => s.fleet.canActivate(s.fleet.loan(loan.id), s.assessment), /connected/);
  assert.equal(s.fleet.loan(loan.id).status, "stale");
  s = setup(); loan = s.fleet.request("operator-a", s.request(), s.assessment);
  s.fleet.decide("operator-b", { type: "decide-loan", requestId: "fresh-consent", loan: loan.id, revision: 0, action: "accept", reason: "Yes" });
  assert.throws(() => s.fleet.canActivate(s.fleet.loan(loan.id), { ...s.assessment, fingerprint: "changed" }), /conditions changed/);
  s.fleet.canActivate(s.fleet.loan(loan.id), s.assessment); s.fleet.activate(s.fleet.loan(loan.id), s.assessment);
  s.task.assignee = loan.vehicle; s.task.status = "assigned";
  s.fleet.connected("operator-a", -1); s.fleet.update(); assert.equal(s.fleet.loan(loan.id).status, "active");
  assert.throws(() => s.fleet.authorize("operator-a", [{ kind: "rtb", vehicle: "ROVER-6", reason: "Offline" }]), /disconnected/);
  s.task.status = "done"; s.fleet.update(); assert.equal(s.fleet.loan(loan.id).status, "returned");
});
test("equal/higher-priority and queued work are protected; worker loan options use actual planning checks", () => {
  const { frame, fleet, assessment, request, sim } = setup();
  const rover = frame.vehicles.find((v) => v.spec.id === "ROVER-6")!; rover.report.taskId = "PROTECTED";
  frame.tasks.push({ ...frame.tasks.find((t) => t.type === "deliver")!, id: "PROTECTED", priority: 1, status: "assigned", assignee: "ROVER-6" });
  assert.throws(() => fleet.request("operator-a", request(), assessment), /equal\/higher/);
  rover.report.taskId = null; rover.queued = "PROTECTED";
  assert.throws(() => fleet.request("operator-a", request(), assessment), /queued/);
  rover.queued = undefined;
  sim.loadObservedFrame(frame); const planner = new Planner(sim);
  const result = planner.assessLoan("ROVER-6", "URGENT", "mission", "operator-a", fleet.state());
  assert.equal(result.feasible, true); assert.equal(result.significant, true); assert.ok(result.etaS! > 0);
  assert.equal(planner.assessLoan("HAWK-1", "URGENT", "mission", "operator-a", fleet.state()).feasible, false);
});
test("dependent actions wait for observed prerequisites and old-controller approvals are discarded", () => {
  const { fleet } = setup(); const approvals = new CoordinatedApprovals();
  const c: any = { id: "child", vehicle: "ROVER-6", kind: "rtb", status: "pending", dependsOn: [{ change: "parent", state: "completed" }] };
  const parent: any = { id: "parent", vehicle: "HAWK-1", status: "approved", execution: { state: "confirmed" } };
  const plan = { proposals: [{ id: "p", changes: [c, parent], issues: [] }] } as unknown as PlanState;
  approvals.stage("operator-b", { type: "decide", proposalId: "p", changeId: "child", action: "approve" }, plan, fleet);
  assert.equal(approvals.ready(plan, fleet).length, 0);
  parent.execution.state = "completed"; assert.equal(approvals.ready(plan, fleet).length, 1);
  approvals.stage("operator-b", { type: "decide", proposalId: "p", changeId: "child", action: "approve" }, plan, fleet);
  fleet.assign("supervisor", { type: "assign-control", requestId: "change", vehicle: "ROVER-6", operator: "operator-a", revision: 1, reason: "Transfer" });
  assert.equal(approvals.ready(plan, fleet).length, 0);
});

test("deferred simulator commands recheck their grant at activation instead of replaying old control", () => {
  const { sim } = createWorld(); const v = sim.vehicle("ROVER-1")!, current = sim.tasks.get(v.state.taskId!)!;
  const queued = { ...current, id: "QUEUED-OLD-CONTROLLER", status: "assigned" as const, assignee: v.spec.id };
  sim.tasks.set(queued.id, queued); v.queued = queued.id; v.legs = []; v.mode = { kind: "dwell", untilT: 0, action: "deliver" };
  let checked = false;
  sim.queueGuard = (vehicle, task) => { checked = true; assert.equal(vehicle, v.spec.id); assert.equal(task, queued.id); return false; };
  sim.seek(2);
  assert.equal(checked, true); assert.equal(queued.status, "pending"); assert.equal(queued.assignee, null);
  assert.equal(v.queued, undefined); assert.notEqual(v.state.taskId, queued.id);
});

test("loan rejection, cancellation, active expiry and mission interruption have terminal states", () => {
  for (const action of ["reject", "cancel"] as const) {
    const s = setup(), l = s.fleet.request("operator-a", s.request(), s.assessment);
    s.fleet.decide(action === "cancel" ? "operator-a" : "operator-b", { type: "decide-loan", requestId: action, loan: l.id, revision: 0, action, reason: action });
    assert.equal(s.fleet.loan(l.id).status, action === "cancel" ? "cancelled" : "rejected");
  }
  for (const reason of ["expiry", "interrupt"] as const) {
    const s = setup(), l = s.fleet.request("operator-a", s.request(), s.assessment);
    s.fleet.decide("operator-b", { type: "decide-loan", requestId: "yes", loan: l.id, revision: 0, action: "accept", reason: "Yes" });
    s.fleet.canActivate(s.fleet.loan(l.id), s.assessment); s.fleet.activate(s.fleet.loan(l.id), s.assessment);
    s.task.status = "assigned"; s.task.assignee = l.vehicle;
    if (reason === "expiry") s.frame.t = 301; else s.task.assignee = null;
    s.fleet.update(); assert.equal(s.fleet.loan(l.id).status, "returned"); assert.equal(s.fleet.control(l.vehicle).controller, "operator-b");
  }
});

test("a loan cannot consume the lender's sole resource for an equal/higher-priority pending mission", () => {
  const { frame, fleet, sim } = setup();
  frame.tasks.push({ ...frame.tasks.find((t) => t.id === "URGENT")!, id: "LENDER-P1", priority: 1 });
  fleet.mission("LENDER-P1"); fleet.assign("supervisor", { type: "assign-mission", requestId: "lender", task: "LENDER-P1", operator: "operator-b", revision: 0, reason: "Lender urgent task" });
  sim.loadObservedFrame(frame);
  const assessment = new Planner(sim).assessLoan("ROVER-6", "URGENT", "mission", "operator-a", fleet.state());
  assert.equal(assessment.feasible, false); assert.match(assessment.reason, /Lender/);
});
