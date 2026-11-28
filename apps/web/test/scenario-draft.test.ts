import { test } from "node:test";
import assert from "node:assert/strict";
import type { ScenarioDraft } from "@shepherd/shared";
import { editDraft, acceptProposal, proposalIsCurrent } from "../src/injector/scenarioDraft";

const initial: ScenarioDraft = { id: "00000000-0000-4000-8000-000000000000", baseId: "base", baseHash: "0".repeat(64), revision: 0,
  name: "Exercise", originalPrompt: "Generate", settings: { durationSeconds: 2700, difficulty: "medium", allowedKinds: ["battery-fault"] }, events: [] };
test("manual edits increment revision without mutating the requested snapshot", () => {
  const changed = editDraft(initial, { name: "Manual edit" });
  assert.equal(changed.revision, 1); assert.equal(initial.name, "Exercise");
  assert.equal(proposalIsCurrent(changed, initial, "session", "session"), false);
  assert.throws(() => acceptProposal(changed, initial, [], "session", "session"), /Draft changed/);
});
test("late results after session/base/draft changes cannot overwrite current work", () => {
  assert.equal(proposalIsCurrent(initial, initial, "second", "first"), false);
  assert.equal(proposalIsCurrent({ ...initial, baseHash: "1".repeat(64) }, initial, "session", "session"), false);
  assert.equal(proposalIsCurrent({ ...initial, id: "different" }, initial, "session", "session"), false);
  assert.equal(proposalIsCurrent(null, initial, "session", "session"), false);
});
test("explicit acceptance copies proposal events and advances the draft revision", () => {
  const events = [{ id: "fault", kind: "battery-fault" as const, atSeconds: 60, vehicle: "ROVER-1", energy: 0.2, note: "Fault", rationale: "Practice" }];
  const accepted = acceptProposal(initial, initial, events, "session", "session");
  assert.equal(accepted.revision, 1); assert.deepEqual(accepted.events, events); assert.notEqual(accepted.events, events);
  events[0].energy = 0;
  assert.equal(accepted.events[0].kind === "battery-fault" && accepted.events[0].energy, 0.2);
});
