import { test } from "node:test";
import assert from "node:assert/strict";
import { World, at, baseScenario } from "./harness";
import { PlannerHost } from "../src/planner-host";
import { Monitor } from "../src/monitor";
import { executeBatch } from "../src/commands";
import { ClientSchema } from "../src/client-schema";
import { createWorld } from "../src/world";

test("relay receipts distinguish transit, verified restoration and later contact loss", async () => {
  const { sim } = createWorld();
  const host = new PlannerHost(10_000);
  try {
    sim.seek(at("03:13") + 21);
    const reply = await host.request({ frame: sim.observedFrame(), triggers: ["jamming"] });
    const proposal = reply.plan.proposals.find((p) => p.changes.some((c) => c.kind === "relay" && c.status === "pending"))!;
    assert.ok(proposal);
    assert.ok(["feasible", "best-within-budget", "proven-optimal"].includes(proposal.search.quality ?? ""));
    const relay = proposal.changes.find((c) => c.kind === "relay")!;
    const decision = await host.request({ frame: sim.observedFrame(), triggers: [], decision: { type: "decide", proposalId: proposal.id, changeId: relay.id, action: "approve" } });
    const receipt = executeBatch(sim, decision.intents);
    assert.equal(receipt.ok, true, receipt.detail);
    const find = (r: typeof reply) => r.plan.proposals.flatMap((p) => p.changes).find((c) => c.id === relay.id)!;
    const accepted = find(await host.request({ frame: sim.observedFrame(), triggers: [], receipt }));
    assert.equal(accepted.execution?.state, "confirmed");
    assert.notEqual(accepted.progress?.state, "done", "acceptance alone cannot establish contact restoration");
    const unverified = sim.observedFrame();
    const aircraft = unverified.vehicles.find((v) => v.spec.id === relay.vehicle)!;
    aircraft.mode = { kind: "orbit", center: relay.at!, radiusM: 100, angle: 0, relay: true };
    for (const id of relay.verifies ?? []) unverified.vehicles.find((v) => v.spec.id === id)!.report.contact = false;
    const waiting = find(await host.request({ frame: unverified, triggers: [] }));
    assert.equal(waiting.execution?.state, "confirmed");
    assert.match(waiting.progress!.text, /waiting to verify/);
    sim.seek(at("03:18")); // HAWK-2 reaches the relay point ~03:17:16 (headwind in the default weather)
    const verified = find(await host.request({ frame: sim.observedFrame(), triggers: [] }));
    assert.equal(verified.execution?.state, "completed");
    assert.match(verified.progress!.text, /supported contacts verified/);
    const lost = sim.observedFrame();
    lost.vehicles.find((v) => v.spec.id === relay.verifies![0])!.report.contact = false;
    const historical = find(await host.request({ frame: lost, triggers: [] }));
    assert.equal(historical.execution?.state, "completed", "an observed restoration remains a historical achievement");
    assert.equal(historical.progress?.state, "done");
    assert.doesNotMatch(historical.progress!.text, /waiting to verify/);
    assert.match(historical.progress!.text, /out of contact again/);
  } finally { host.close(); }
});

test("observed snapshots do not reveal hidden movement, health or task completion", () => {
  const w = new World();
  const v = w.v("ROVER-1");
  const initial = w.sim.observedFrame();
  const task = w.sim.tasks.get(v.report.taskId!)!;
  v.report = { ...v.report, contact: false };
  v.state.pos = [0, 0]; v.state.energy = 0; v.depleted = true; v.destroyed = true; v.epoch++;
  task.status = "done";
  const frame = w.sim.observedFrame();
  const observed = frame.vehicles.find((x) => x.spec.id === v.spec.id)!;
  assert.deepEqual(observed.report.pos, initial.vehicles.find((x) => x.spec.id === v.spec.id)!.report.pos);
  assert.equal(observed.depleted, false);
  assert.notEqual(observed.destroyed, true);
  assert.equal(frame.tasks.find((x) => x.id === task.id)!.status, "assigned");
  observed.report.energy = 0.123;
  assert.notEqual(v.report.energy, 0.123, "snapshots must not alias live reports");
});

test("acknowledging an anomaly does not resolve it; new episodes reopen it", () => {
  const w = new World(), monitor = new Monitor();
  const v = structuredClone(w.v("ROVER-1").report);
  v.contact = false;
  monitor.update([v], 1);
  const id = monitor.state()[0].id;
  monitor.acknowledge(id, 2);
  monitor.update([v], 3);
  assert.equal(monitor.state()[0].state, "acknowledged");
  v.contact = true;
  monitor.update([v], 4);
  assert.equal(monitor.state()[0].state, "resolved");
  v.contact = false;
  monitor.update([v], 5);
  assert.ok(monitor.state().some((a) => a.id !== id && a.state === "open"));
});

test("an invalid command in a batch prevents every command from executing", () => {
  const w = new World();
  const v = w.v("ROVER-1"), before = v.state.order;
  const result = executeBatch(w.sim, [
    { kind: "rtb", vehicle: v.spec.id, reason: "test" },
    { kind: "rtb", vehicle: "missing", reason: "test" },
  ]);
  assert.equal(result.ok, false);
  assert.equal(v.state.order, before);
});

test("a hung planner times out while the monitoring event loop keeps ticking", async () => {
  const w = new World();
  const host = new PlannerHost(150, new URL("./fixtures/busy-worker.mjs", import.meta.url));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    await assert.rejects(host.request({ frame: w.sim.observedFrame(), triggers: ["test"] }), /timed out/);
    assert.ok(ticks >= 3, `monitoring ran ${ticks} times while worker hung`);
  } finally { clearInterval(timer); host.close(); }
});

test("real worker computes proposals, dispatches intents and confirms receipts", async () => {
  const w = new World();
  w.until(at("03:11"));
  const host = new PlannerHost(10_000);
  try {
    const reply = await host.request({ frame: w.sim.observedFrame(), triggers: ["test"], searchBudget: { milliseconds: 0 } });
    const proposal = reply.plan.proposals.find((p) => p.changes.some((c) => c.status === "pending"));
    assert.ok(proposal);
    assert.equal(proposal.search.quality, "feasible", "budgeted worker cannot claim an unproven optimum");
    assert.ok(reply.events.some((e) => e.code === "plan" && e.text.includes("Feasible assignment")));
    const decision = await host.request({ frame: w.sim.observedFrame(), triggers: [], decision: { type: "approve-all", proposalId: proposal.id } });
    assert.ok(decision.intents.length > 0);
    assert.ok(decision.plan.proposals.flatMap((p) => p.changes).some((c) => c.execution?.state === "sent"));
    const receipt = executeBatch(w.sim, decision.intents);
    assert.equal(receipt.ok, true, receipt.detail);
    const confirmed = await host.request({ frame: w.sim.observedFrame(), triggers: [], receipt });
    assert.ok(confirmed.plan.proposals.flatMap((p) => p.changes).some((c) => c.execution?.state === "confirmed"));
    const assigned = confirmed.plan.proposals.flatMap((p) => p.changes).find((c) => c.kind === "assign" && c.status === "approved")!;
    const frame = w.sim.observedFrame();
    frame.vehicles.find((v) => v.spec.id === assigned.vehicle)!.report.contact = false;
    const offline = await host.request({ frame, triggers: [] });
    assert.equal(offline.plan.proposals.flatMap((p) => p.changes).find((c) => c.id === assigned.id)!.progress!.state, "unknown");
    host.close();
    const recovered = await host.request({ frame: w.sim.observedFrame(), triggers: ["restart"] });
    assert.equal(recovered.intents.length, 0, "restart must not replay previously dispatched commands");
    assert.ok(recovered.plan.proposals.flatMap((p) => p.changes).some((c) => c.id === assigned.id && c.status === "approved"));
  } finally { host.close(); }
});

test("out-of-range delivery approval survives the worker and command batch", { timeout: 30_000 }, async () => {
  const { sim } = new World({ ...baseScenario(), script: [] });
  sim.seek(595);
  sim.inject({ kind: "request", to: "COY3", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "medical" });
  sim.seek(605);
  const host = new PlannerHost(10_000);
  try {
    const reply = await host.request({ frame: sim.observedFrame(), triggers: ["new request"] });
    const proposal = reply.plan.proposals.find((p) => p.changes.some((c) => c.kind === "assign" && sim.tasks.get(c.task!)?.to === "COY3"));
    assert.ok(proposal);
    const step = proposal.changes.find((c) => c.kind === "assign" && sim.tasks.get(c.task!)?.to === "COY3")!;
    const vehicle = sim.vehicle(step.vehicle)!;
    const task = sim.tasks.get(step.task!)!;
    assert.equal(reply.intents.length, 0, "a proposal cannot authorize lost-link continuation");
    assert.notEqual(vehicle.continueOnLostLink, true);
    assert.match(proposal.issues.find((i) => i.changeIds.includes(step.id))!.story!.result, /leaves radio range/);
    const decision = await host.request({ frame: sim.observedFrame(), triggers: [], decision: { type: "approve-all", proposalId: proposal.id } });
    assert.ok(decision.intents.some((i) => i.kind === "assign" && i.task === task.id && i.continueOnLostLink === true));
    assert.notEqual(vehicle.continueOnLostLink, true, "the worker cannot mutate the authoritative vehicle");
    const receipt = executeBatch(sim, decision.intents);
    assert.equal(receipt.ok, true, receipt.detail);
    assert.equal(vehicle.continueOnLostLink, true);
    sim.seek(proposal.createdT + step.etaS! + 10 * 60);
    assert.equal(task.status, "done", "the approved route completes through the production dispatch path");
    assert.ok(sim.events.some((e) => e.vehicle === step.vehicle && /continuing its approved route/.test(e.text)));
  } finally { host.close(); }
});

test("approval rechecks alternatives and a group before executing any step", () => {
  const w = new World();
  w.until(at("03:11"));
  const proposal = w.pendingProposals()[0];
  const assignment = proposal.changes.find((c) => c.kind === "assign" && c.status === "pending")!;
  const returnStep = proposal.changes.find((c) => c.kind === "rtb")!;
  const before = w.v(returnStep.vehicle).state.order;
  w.sim.inject({ kind: "motor", vehicle: assignment.vehicle });
  w.planner.approveAll(proposal.id);
  assert.equal(w.v(returnStep.vehicle).state.order, before);
  assert.ok(proposal.changes.every((c) => c.status !== "approved"));
});

test("route preferences and prohibitions remain distinct after restoring a checkpoint", () => {
  const w = new World();
  w.until(at("03:11"));
  const proposal = w.pendingProposals()[0];
  const assignment = proposal.changes.find((c) => c.kind === "assign" && c.status === "pending")!;
  w.planner.decide(proposal.id, assignment.id, "reject", "block-route");
  const hard = w.planner.constraints.find((c) => c.kind === "block-route")!;
  assert.ok(hard);
  assert.ok(w.sim.roads.g.edges.some((_, e) => w.planner.edgeFactor(e) === Infinity));
  const saved = structuredClone(w.planner.checkpoint());
  w.planner.restore(saved);
  assert.ok(w.sim.roads.g.edges.some((_, e) => w.planner.edgeFactor(e) === Infinity));
  w.planner.removeConstraint(hard.id);
  assert.ok(w.sim.roads.g.edges.every((_, e) => w.planner.edgeFactor(e) !== Infinity));
});

test("invalid and unbounded client commands are rejected", () => {
  for (const command of [
    { type: "setSpeed", speed: null }, { type: "setSpeed", speed: Infinity },
    { type: "seek", t: 1e12 }, { type: "decide", action: "anything" },
    { type: "inject", injection: { kind: "battery", vehicle: "x", energy: 2 } },
  ]) assert.equal(ClientSchema.safeParse({ ...command, session: "test" }).success, false);
});
