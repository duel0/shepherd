import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AfterActionArchive } from "../src/integration/after-action";
import { ReviewStore } from "../src/integration/review-store";
import { createWorld } from "../src/world";
import { Planner } from "../src/planner";

test("saved reviews survive a new store, serialize updates and remain isolated by session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "shepherd-review-test-"));
  try {
    const { sim, scenario } = createWorld();
    const input = { session: "first", scenario, t: 0, events: [], plan: new Planner(sim).state(), monitor: { anomalies: [], planner: { state: "idle" as const } } };
    const archive = new AfterActionArchive();
    const first = archive.snapshot(input), store = new ReviewStore(directory);
    await Promise.all([store.save(first), store.save({ ...first, t: 20 })]);
    input.session = "second";
    await store.save(archive.snapshot(input)); await store.flush();
    const restarted = new ReviewStore(directory);
    assert.equal((await restarted.load("first"))!.t, 20);
    assert.equal((await restarted.load("second"))!.session, "second");
    assert.equal((await restarted.list()).length, 2);
    assert.equal(await restarted.load("../escape"), null);
    await assert.rejects(store.save({ ...first, session: "../escape" }), /Invalid review session/);
  } finally {
    assert.ok(directory.startsWith(join(tmpdir(), "shepherd-review-test-")));
    await rm(directory, { recursive: true, force: true });
  }
});

test("brief identifies observed late deliveries and rejected orders with evidence, without assigning blame", () => {
  const { sim, scenario } = createWorld();
  const task = [...sim.tasks.values()].find((t) => t.type === "deliver")!;
  task.status = "done"; task.deadline = 10; task.doneT = 20;
  const input = { session: "brief", scenario, t: 30, events: [], plan: { ...new Planner(sim).state(), tasks: [task] }, monitor: { anomalies: [], planner: { state: "idle" as const } } };
  const archive = new AfterActionArchive();
  archive.capture(input);
  archive.recordGroup({ requestId: "order", action: "rtb", unassignedTasks: [], results: [{ vehicle: "ROVER-1", state: "rejected", detail: "No contact" }] }, 30);
  const result = archive.snapshot(input);
  assert.match(result.brief.overview, /1\/1/);
  assert.ok(result.brief.findings.some((f) => /late/.test(f.text)));
  assert.ok(result.brief.findings.some((f) => /rejected/.test(f.text)));
  assert.ok(result.brief.findings.every((f) => f.evidence.every((id) => result.entries.some((e) => e.id === id))));
  assert.ok(result.brief.limits.some((s) => /not proven operator mistakes/.test(s)));
});

test("group decisions count once in operator totals and reset with the session", () => {
  const { sim, scenario } = createWorld(), archive = new AfterActionArchive();
  const input = { session: "counts", scenario, t: 0, events: [], plan: new Planner(sim).state(), monitor: { anomalies: [], planner: { state: "idle" as const } } };
  archive.capture(input);
  const group = { requestId: "counted", action: "rtb" as const, unassignedTasks: [], results: [
    { vehicle: "ROVER-1", state: "confirmed" as const, detail: "Accepted" },
    { vehicle: "ROVER-2", state: "rejected" as const, detail: "No contact" },
  ] };
  archive.recordGroup(group, 0); archive.recordGroup(group, 0);
  const snapshot = archive.snapshot(input);
  assert.equal(snapshot.summary.approvedByOperator, 1);
  assert.equal(snapshot.summary.operatorGroupOrders, 2);
  assert.equal(snapshot.summary.operatorGroupAccepted, 1);
  assert.equal(snapshot.summary.operatorGroupRejected, 1);
  assert.deepEqual(archive.groupCounts("another-session"), { confirmed: 0, rejected: 0 });
  assert.equal(archive.snapshot({ ...input, session: "reset" }).summary.operatorGroupOrders, 0);
});
