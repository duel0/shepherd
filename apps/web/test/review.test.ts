import { test } from "node:test";
import assert from "node:assert/strict";
import { AfterActionArchive } from "../../server/src/integration/after-action";
import { isCurrentReview, reviewEntries } from "../src/review";

test("review ignores other sessions and pagination filters the retained chronological history", () => {
  const archive = new AfterActionArchive(3);
  const snapshot = archive.snapshot({ session: "new", scenario: { id: "test", name: "test", start: "2026-11-28T00:00:00Z" }, t: 10,
    events: [1, 2, 3, 4].map((id) => ({ id, t: id, vehicle: "A", text: `Report ${id}`, source: "telemetry" as const, severity: "info" as const, code: "report" })),
    plan: { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: null }, monitor: { anomalies: [], planner: { state: "idle" } },
  });
  assert.equal(isCurrentReview(snapshot, "old"), false);
  assert.equal(isCurrentReview(snapshot, "new"), true);
  assert.equal(isCurrentReview({}, "new"), false);
  assert.equal(snapshot.retention.droppedEntries, 1);
  assert.deepEqual(reviewEntries(snapshot, "all", 0, 2).entries.map((e) => e.t), [2, 3]);
  assert.deepEqual(reviewEntries(snapshot, "all", 99, 2).entries.map((e) => e.t), [4]);
  assert.equal(reviewEntries(snapshot, "decision", 0).total, 0);
});
