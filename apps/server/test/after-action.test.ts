import { test } from "node:test";
import assert from "node:assert/strict";
import { AfterActionArchive, type ReviewInput } from "../src/integration/after-action";
import { createWorld } from "../src/world";
import { Planner } from "../src/planner";

function input(): ReviewInput {
  const { sim, scenario } = createWorld();
  return { session: "one", scenario, t: sim.t, events: [], plan: new Planner(sim).state(), monitor: { anomalies: [], planner: { state: "idle" } } };
}

test("after-action archive retains visible history across client-sized snapshots without duplicates", () => {
  const archive = new AfterActionArchive(), state = input();
  state.events = [
    { id: 1, t: 1, vehicle: "ROVER-1", severity: "warn", code: "fault", text: "Visible report", source: "telemetry" },
    { id: 2, t: 2, vehicle: "ROVER-1", severity: "crit", code: "fault", text: "Hidden fault", source: "simulation" },
  ];
  archive.capture(state); archive.capture(state);
  state.events = [{ id: 3, t: 3, vehicle: "OPERATOR", severity: "info", code: "decision", text: "Approved", source: "operator" }];
  const review = archive.snapshot(state);
  assert.deepEqual(review.entries.filter((entry) => entry.kind === "event").map((entry) => entry.sourceEventId), [1, 3]);
  assert.doesNotMatch(JSON.stringify(review), /Hidden fault/);
  review.entries[0].title = "edited by caller";
  assert.notEqual(archive.snapshot(state).entries[0].title, "edited by caller");
});

test("after-action records proposals, decisions and acceptance separately from observed completion", () => {
  const archive = new AfterActionArchive(), state = input();
  const { sim } = createWorld(), planner = new Planner(sim);
  sim.seek(1200); planner.run(["battery"]);
  state.t = sim.t; state.plan = planner.state();
  archive.capture(state);
  const proposal = state.plan.proposals.find((p) => p.changes.some((c) => c.status === "pending"))!;
  assert.ok(proposal);
  const change = proposal.changes[0];
  change.status = "approved"; change.decidedBy = "operator"; change.decidedT = state.t;
  change.execution = { state: "confirmed", updatedT: state.t };
  archive.capture(state); archive.capture(state);
  let review = archive.snapshot(state);
  assert.equal(review.entries.filter((entry) => entry.kind === "decision" && entry.changeId === change.id).length, 1);
  assert.equal(review.entries.filter((entry) => entry.kind === "execution" && entry.changeId === change.id).length, 1);
  assert.equal(review.summary.approvedByOperator, 1);
  const limited = new AfterActionArchive(100, 1);
  const old = structuredClone(proposal);
  old.id = "old"; old.changes = [];
  state.plan.proposals = [old, proposal];
  limited.capture(state);
  const firstCount = limited.snapshot(state).entries.filter((entry) => entry.kind === "proposal").length;
  assert.equal(limited.snapshot(state).entries.filter((entry) => entry.kind === "proposal").length, firstCount, "retention must not recreate old proposals on every capture");
  assert.equal(limited.snapshot(state).retention.droppedProposals, 1);
  assert.ok(!review.entries.some((entry) => entry.title.endsWith(": completed")));
  state.plan.proposals = []; // live planner UI prunes older proposals
  review = archive.snapshot(state);
  assert.ok(review.proposals.some((p) => p.id === proposal.id));
  assert.equal(review.summary.approvedByOperator, 1);
});

test("after-action reset isolates sessions and retention loss is explicit", () => {
  const archive = new AfterActionArchive(2, 1), state = input();
  state.plan.tasks = [];
  state.events = [1, 2, 3].map((id) => ({ id, t: id, vehicle: "SHEPHERD", severity: "info", code: "plan", text: `Event ${id}`, source: "assessment" }));
  const truncated = archive.snapshot(state);
  assert.equal(truncated.entries.length, 2); assert.equal(truncated.retention.droppedEntries, 1);
  state.session = "two"; state.events = []; state.t = 0;
  const reset = archive.snapshot(state);
  assert.equal(reset.session, "two"); assert.equal(reset.entries.length, 0);
  assert.equal(reset.retention.droppedEntries, 0);
});

test("summary counts only observed completed deliveries and exposes deadline denominators", () => {
  const archive = new AfterActionArchive(), state = input();
  const deliveries = state.plan.tasks.filter((task) => task.type === "deliver");
  deliveries[0].status = "done"; deliveries[0].doneT = 100; deliveries[0].deadline = 100;
  deliveries[1].status = "done"; deliveries[1].doneT = 101; deliveries[1].deadline = 100;
  deliveries[2].status = "done"; deliveries[2].doneT = 100;
  state.plan.tasks = deliveries;
  const review = archive.snapshot(state);
  assert.equal(review.summary.completed, 3); assert.equal(review.summary.onTime, 1);
  assert.equal(review.summary.late, 1); assert.equal(review.summary.completedWithoutDeadline, 1);
});
