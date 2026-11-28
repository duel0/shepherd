import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "../src/world";
import { compareObservedFrame } from "../src/integration/observed-evaluation";

test("strategy comparison gives fresh real workers identical observed frames and no execution authority", { timeout: 30000 }, async () => {
  const { sim } = createWorld();
  sim.seek(1200);
  const frame = sim.observedFrame();
  const original = structuredClone(frame);
  // Change hidden state after capturing: it must never reach the comparison.
  sim.vehicle("ROVER-3")!.state.energy = 0.99;
  const result = await compareObservedFrame(frame);
  assert.deepEqual(frame, original);
  assert.equal(result.rows.length, 5);
  assert.equal(new Set(result.rows.map((r) => r.frameSha256)).size, 1);
  const exact = result.rows.find((r) => r.strategy === "ranked exact")!;
  const budgeted = result.rows.find((r) => r.strategy === "ranked budgeted")!;
  assert.equal(exact.quality, "proven-optimal");
  assert.ok(exact.proposedTasks > 0);
  assert.ok(["feasible", "best-within-budget", "proven-optimal"].includes(budgeted.quality));
  if (budgeted.quality === "proven-optimal") assert.deepEqual(budgeted.objective, exact.objective);
});

test("observed scarce-vehicle frame distinguishes greedy from exact and bounded production planning", { timeout: 30000 }, async () => {
  const { sim } = createWorld();
  sim.seek(595);
  sim.vehicle("ROVER-5")!.state.energy = 0.3;
  sim.inject({ kind: "request", to: "PLT3-2", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "medical" });
  sim.inject({ kind: "request", to: "COY2", priority: 2, cargo: { kind: "ammo", kg: 400 }, label: "ammo" });
  sim.seek(605);
  const { rows } = await compareObservedFrame(sim.observedFrame());
  const greedy = rows.find((r) => r.strategy === "greedy")!;
  const exact = rows.find((r) => r.strategy === "ranked exact")!;
  const bounded = rows.find((r) => r.strategy === "ranked budgeted")!;
  assert.equal(greedy.proposedTasks, 1);
  assert.equal(exact.proposedTasks, 2);
  assert.ok(exact.objective!.valueLost < greedy.objective!.valueLost);
  assert.equal(new Set(exact.assignments.map((a) => a.vehicle)).size, exact.assignments.length);
  if (bounded.quality === "proven-optimal") assert.deepEqual(bounded.objective, exact.objective);
});
