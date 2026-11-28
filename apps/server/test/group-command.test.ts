import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "../src/world";
import { PlannerHost } from "../src/planner-host";
import { executeBatch } from "../src/commands";
import { ClientSchema } from "../src/client-schema";
import { readFileSync } from "node:fs";
import { ScenarioSchema } from "@shepherd/shared";
import { Simulation } from "../src/sim";
import { Planner } from "../src/planner";
import type { Change, Proposal } from "@shepherd/shared";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import type { PlannerRequest, PlannerReply } from "../src/planner-protocol";

test("group orders reject duplicate vehicles, oversized groups and missing session", () => {
  const message = { type: "group-command", action: "rtb", requestId: "one", vehicles: ["ROVER-1"], session: "test" };
  assert.equal(ClientSchema.safeParse(message).success, true);
  assert.equal(ClientSchema.safeParse({ ...message, vehicles: ["ROVER-1", "ROVER-1"] }).success, false);
  assert.equal(ClientSchema.safeParse({ ...message, vehicles: Array.from({ length: 201 }, (_, i) => `V${i}`) }).success, false);
  assert.equal(ClientSchema.safeParse({ ...message, session: undefined }).success, false);
});

test("group return uses a real worker and independently rejects unreachable vehicles", async () => {
  const { sim } = createWorld();
  sim.vehicle("ROVER-2")!.report.contact = false;
  const original = sim.vehicle("ROVER-1")!.state.order;
  const host = new PlannerHost(10_000);
  try {
    const reply = await host.request({ frame: sim.observedFrame(), triggers: [], decision: {
      type: "group-command", requestId: "return", action: "rtb", vehicles: ["ROVER-1", "ROVER-2", "missing"],
    } });
    assert.equal(sim.vehicle("ROVER-1")!.state.order, original, "worker cannot mutate authoritative vehicles");
    assert.deepEqual(reply.intents.map((i) => i.vehicle), ["ROVER-1"]);
    assert.equal(reply.groupResult!.results.filter((r) => r.state === "rejected").length, 2);
    assert.equal(executeBatch(sim, reply.intents).ok, true);
    assert.match(sim.vehicle("ROVER-1")!.state.order, /operator group order/);
    assert.equal(sim.vehicle("ROVER-1")!.report.status, "rtb", "paused simulation reports a return immediately");
    assert.notEqual(sim.vehicle("ROVER-2")!.state.status, "rtb");
  } finally { host.close(); }
});

test("group task assignment distributes pending deliveries across selected free vehicles", async () => {
  const { sim } = createWorld();
  sim.seek(595);
  sim.inject({ kind: "request", to: "COY2", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "group medical" });
  sim.inject({ kind: "request", to: "PLT3-2", priority: 2, cargo: { kind: "ammo", kg: 100 }, label: "group ammo" });
  sim.seek(605);
  const tasks = sim.observedFrame().tasks.filter((t) => t.label.includes("group ")).map((t) => t.id);
  assert.equal(tasks.length, 2);
  const host = new PlannerHost(10_000);
  try {
    const reply = await host.request({ frame: sim.observedFrame(), triggers: [], decision: {
      type: "group-command", requestId: "assign", action: "assign", vehicles: ["ROVER-5", "ROVER-6"], tasks,
    } });
    const orders = reply.intents.filter((i) => i.kind === "assign");
    assert.equal(orders.length, 2);
    assert.equal(new Set(orders.map((i) => i.vehicle)).size, 2);
    assert.equal(new Set(orders.map((i) => i.task)).size, 2);
    assert.equal(executeBatch(sim, orders).ok, true);
    for (const id of tasks) assert.equal(sim.tasks.get(id)!.status, "assigned");
    const again = await host.request({ frame: sim.observedFrame(), triggers: [], decision: {
      type: "group-command", requestId: "again", action: "assign", vehicles: ["ROVER-5", "ROVER-6"], tasks,
    } });
    assert.equal(again.intents.length, 0, "assigned tasks cannot be stolen or resent");
  } finally { host.close(); }
});

test("returning one rover proposes replacement/relay support without dispatching any HAWK", { timeout: 20000 }, async () => {
  const { sim } = createWorld(); sim.seek(374);
  const hawks = sim.vehicles.filter((v) => v.spec.id.startsWith("HAWK-"));
  const before = hawks.map((v) => ({ id: v.spec.id, order: v.state.order, task: v.state.taskId }));
  const host = new PlannerHost(10000);
  try {
    const returned = await host.request({ frame: sim.observedFrame(), triggers: [], decision: {
      type: "group-command", requestId: "rover-only", action: "rtb", vehicles: ["ROVER-4"],
    } });
    assert.deepEqual(returned.intents.map((i) => ({ vehicle: i.vehicle, kind: i.kind })), [{ vehicle: "ROVER-4", kind: "rtb" }]);
    assert.equal(executeBatch(sim, returned.intents).ok, true);
    const replanned = await host.request({ frame: sim.observedFrame(), triggers: ["operator group orders reviewed"], receipt: { ok: true, groupResult: returned.groupResult } });
    assert.equal(replanned.plan.authority, "ask-all");
    assert.deepEqual(replanned.intents, [], "replanning must not execute the suggested support aircraft");
    const changes = replanned.plan.proposals.flatMap((p) => p.changes);
    assert.ok(changes.some((c) => c.kind === "assign" && c.status === "pending"));
    assert.ok(changes.some((c) => c.kind === "relay" && c.vehicle.startsWith("HAWK-") && c.status === "pending"));
    assert.deepEqual(hawks.map((v) => ({ id: v.spec.id, order: v.state.order, task: v.state.taskId })), before);
  } finally { host.close(); }
});

test("a 200-vehicle group returns one result per vehicle within the normal worker budget", async () => {
  const { roads, dem, waterways } = createWorld();
  const scenario = ScenarioSchema.parse(JSON.parse(readFileSync(new URL("../../../data/scenarios/lt-brigade45-0310-x200.json", import.meta.url), "utf8")));
  const sim = new Simulation(scenario, roads, dem, waterways);
  const vehicles = sim.snapshot().map((v) => v.id);
  assert.equal(vehicles.length, 200);
  const host = new PlannerHost();
  try {
    const reply = await host.request({ frame: sim.observedFrame(), triggers: [], decision: { type: "group-command", requestId: "fleet", vehicles, action: "rtb" } });
    assert.equal(reply.groupResult!.results.length, 200);
    assert.equal(new Set(reply.groupResult!.results.map((r) => r.vehicle)).size, 200);
    assert.ok(reply.intents.length > 0);
  } finally { host.close(); }
});

test("group receipts interrupt recon only after dispatch acceptance and retain the result across worker recovery", { timeout: 20_000 }, async () => {
  const { sim } = createWorld(), planner = new Planner(sim);
  sim.cmdRecon("HAWK-1", [sim.vehicle("HAWK-1")!.report.pos, sim.site("COY2")], "test route");
  const recon: Change = { id: "recon-active", kind: "recon", vehicle: "HAWK-1", task: sim.vehicle("HAWK-1")!.report.taskId,
    title: "Scout route", summary: "Scout route", reasons: [], alternatives: [], ifRejected: "No scouting",
    status: "approved", decidedBy: "operator", decidedT: 0, execution: { state: "confirmed", updatedT: 0 } };
  const completed: Change = { ...recon, id: "recon-completed", decidedT: -1, achievedT: -1,
    progress: { state: "done", text: "Earlier route scouted" }, execution: { state: "completed", updatedT: -1 } };
  const proposal: Proposal = { id: "recon-proposal", label: "Recon", createdT: 0, solveMs: 0, triggers: [], issues: [], changes: [completed, recon],
    search: { method: "fixture", needs: 0, plansEvaluated: 0, possiblePlans: 0, nodes: 0, cost: 0, greedyCost: 0 } };
  planner.proposals.push(proposal);
  let worker = new Worker(new URL("../src/planner-worker-entry.mjs", import.meta.url));
  let sequence = 0;
  const request = async (input: Omit<PlannerRequest, "id">) => {
    let timer: ReturnType<typeof setTimeout>;
    const waiting = once(worker, "message");
    worker.postMessage({ ...input, id: ++sequence });
    try {
      return await Promise.race([waiting.then(([reply]) => reply as PlannerReply), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Worker reply missing")), 10_000); })]);
    } finally { clearTimeout(timer!); }
  };
  const find = (reply: PlannerReply, id = recon.id) => reply.plan.proposals.flatMap((p) => p.changes).find((c) => c.id === id)!;
  const order = { type: "group-command" as const, requestId: "return-recon", action: "rtb" as const, vehicles: ["HAWK-1"] };
  try {
    const planned = await request({ frame: sim.observedFrame(), triggers: [], checkpoint: planner.checkpoint(), decision: order });
    assert.equal(find(planned).progress?.state, "underway", "planning a replacement is not confirmed interruption or completion");
    const rejected = { ...planned.groupResult!, results: planned.groupResult!.results.map((r) => ({ ...r, state: "rejected" as const, detail: "Dispatch rejected" })) };
    const unchanged = await request({ frame: sim.observedFrame(), triggers: [], receipt: { ok: true, groupResult: rejected } });
    assert.equal(find(unchanged).execution?.state, "confirmed");
    const accepted = await request({ frame: sim.observedFrame(), triggers: [], decision: { ...order, requestId: "accepted-return" } });
    assert.equal(executeBatch(sim, accepted.intents).ok, true);
    const interrupted = await request({ frame: sim.observedFrame(), triggers: [], receipt: { ok: true, groupResult: accepted.groupResult } });
    assert.equal(find(interrupted).progress?.state, "interrupted");
    assert.equal(find(interrupted).execution?.state, "interrupted");
    assert.equal(find(interrupted).achievedT, undefined);
    assert.equal(find(interrupted, completed.id).execution?.state, "completed", "verified past achievements remain completed");
    await worker.terminate(); worker = new Worker(new URL("../src/planner-worker-entry.mjs", import.meta.url));
    const recovered = await request({ frame: sim.observedFrame(), triggers: [], checkpoint: interrupted.checkpoint });
    assert.equal(find(recovered).execution?.state, "interrupted");
    assert.equal(recovered.intents.length, 0);
  } finally { await worker.terminate(); }
});
