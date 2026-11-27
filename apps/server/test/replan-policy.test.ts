import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld } from "../src/world";
import { ObservedReplanPolicy } from "../src/integration/replan-policy";

test("resource release triggers once and initial idle vehicles do not cause a replan storm", () => {
  const { sim } = createWorld(), policy = new ObservedReplanPolicy();
  const frame = sim.observedFrame();
  assert.deepEqual(policy.update(frame), []);
  const v = frame.vehicles.find((v) => v.spec.id === "ROVER-1")!;
  v.report.taskId = null; v.report.status = "holding";
  v.recoveryAt = 300;
  assert.deepEqual(policy.update(frame), [], "a vehicle awaiting a recovery crew is not free");
  v.recoveryAt = undefined;
  assert.deepEqual(policy.update(frame), ["resource freed: ROVER-1 is available for reassessment"]);
  assert.deepEqual(policy.update(frame), []);
  v.report.contact = false;
  assert.deepEqual(policy.update(frame), []);
  v.report.contact = true;
  assert.equal(policy.update(frame).length, 1, "newly received availability can be reassessed");
});

test("deadline checks include unloading and require received observations", () => {
  const { sim } = createWorld(), policy = new ObservedReplanPolicy();
  const frame = sim.observedFrame();
  const v = frame.vehicles.find((v) => v.spec.id === "ROVER-1")!;
  const task = frame.tasks.find((task) => task.id === v.report.taskId)!;
  task.deadline = 200; v.report.etaS = 100;
  assert.equal(v.mode.kind, "drive");
  assert.match(policy.update(frame).join(), /deadline threatened/); // ETA 100 + unload 120 > deadline 200
  assert.deepEqual(policy.update(frame), [], "persistent threats are coalesced into one episode");
  v.report.etaS = 10;
  policy.update(frame);
  v.report.etaS = 100;
  assert.equal(policy.update(frame).length, 1, "a new threat episode can reopen");
  v.report.contact = false;
  assert.deepEqual(new ObservedReplanPolicy().update(frame), [], "frozen telemetry cannot support a fresh ETA claim");
});

test("unassigned deadline warnings stop at observed completion", () => {
  const { sim } = createWorld(), policy = new ObservedReplanPolicy();
  const frame = sim.observedFrame(), task = frame.tasks[0];
  task.deadline = 100; task.status = "pending"; task.assignee = null;
  frame.t = 39;
  assert.deepEqual(policy.update(frame), []);
  frame.t = 40;
  assert.match(policy.update(frame).join(), /deadline approaching/);
  task.status = "done";
  assert.deepEqual(policy.update(frame), []);
});
