import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateScenarioDraft, buildScenario, relativeClock, eventsFromBase, ScenarioDraftSchema } from "@shepherd/shared";
import { scenarioFixture } from "./scenario-builder-fixture";
import { hashDocument } from "../src/scenario-builder/registry";

test("builder preserves base fields, builds supported script and round-trips an immutable saved version", (t) => {
  const { base, draft, registry, generated } = scenarioFixture(t);
  Object.assign(base, { customMetadata: { preserved: true } });
  draft.baseHash = hashDocument(base);
  const before = structuredClone(base);
  const result = buildScenario(base, draft, "generated-test");
  const { script, id, name, ...unchanged } = result;
  const { script: _script, id: _id, name: _name, ...original } = base;
  assert.deepEqual(unchanged, original); assert.deepEqual(base, before);
  assert.equal(script[0].at, "02:51:00");
  const saved = registry.save(base, draft, [], validateScenarioDraft(base, draft));
  assert.deepEqual(registry.load(saved.id), saved.scenario);
  assert.deepEqual(registry.metadata(saved.id).baseSnapshot, base);
  assert.equal(registry.list().filter((e) => e.generated).length, 1);
  assert.notEqual(registry.save(base, draft, [], validateScenarioDraft(base, draft)).id, saved.id);
  const file = join(generated, `${saved.id}.scenario.json`);
  const changed = JSON.parse(readFileSync(file, "utf8")); changed.vehicles[0].energy = 0;
  writeFileSync(file, JSON.stringify(changed));
  assert.throws(() => registry.load(saved.id), /changed/);
  assert.equal(registry.list().some((e) => e.id === saved.id), false);
  assert.throws(() => registry.load("../escape"), /Invalid/);
});

test("delivery construction uses site references and unique generated task IDs", (t) => {
  const { base, draft } = scenarioFixture(t);
  draft.events = [{ id: "supply", kind: "new-task", atSeconds: 300, deadlineSeconds: 1800, from: "FSP", to: "COY1", cargo: { kind: "medical", kg: 100 }, priority: 2, label: "Supplies", rationale: "Resupply practice" }];
  const event = buildScenario(base, draft, "generated-test").script[0];
  assert.equal(event.kind, "new-task");
  if (event.kind === "new-task") {
    assert.equal(event.task.id, "GEN-supply"); assert.equal(event.task.deadline, "03:20:00");
    assert.equal(event.task.from, "FSP"); assert.equal(event.from, base.sites.find((s) => s.id === "COY1")!.name);
  }
  assert.equal(eventsFromBase(base).length, base.script.length);
});

test("deterministic errors reject unknown references, duplicate IDs, ordering and bounds", (t) => {
  const { base, draft } = scenarioFixture(t);
  draft.events = [draft.events[0], { ...draft.events[0], atSeconds: 30, vehicle: "missing" }];
  assert.match(JSON.stringify(validateScenarioDraft(base, draft).errors), /Duplicate|chronological|Unknown vehicle/);
  assert.equal(validateScenarioDraft(base, draft).errors.length, 3);
  assert.throws(() => buildScenario(base, draft, "test"), /Duplicate/);
  assert.equal(ScenarioDraftSchema.safeParse({ ...draft, events: [{ kind: "motor" }] }).success, false);
  draft.events = [{ id: "bad-zone", kind: "jamming", atSeconds: 2800, zone: "missing", active: true, rationale: "test" }];
  assert.equal(validateScenarioDraft(base, draft).errors.length, 2);
  draft.settings.allowedKinds = ["battery-fault"];
  assert.match(JSON.stringify(validateScenarioDraft(base, draft).errors), /not allowed/);
  base.sites.push(base.sites[0]);
  assert.match(JSON.stringify(validateScenarioDraft(base, draft).errors), /identifiers must be unique/);
});

test("format limits reject midnight crossing and nonzero start seconds; warnings do not block save", (t) => {
  const { base, draft } = scenarioFixture(t);
  assert.equal(validateScenarioDraft(base, draft).errors.length, 0);
  draft.events = [{ id: "too-heavy", kind: "new-task", atSeconds: 60, deadlineSeconds: 120, from: "FSP", to: "COY1", cargo: { kind: "medical", kg: 100000 }, priority: 1, label: "Heavy load", rationale: "Deliberately difficult" }];
  let check = validateScenarioDraft(base, draft);
  assert.equal(check.errors.length, 0); assert.match(JSON.stringify(check.warnings), /compatible|10 minutes/);
  draft.events[0].deadlineSeconds = 30;
  assert.match(JSON.stringify(validateScenarioDraft(base, draft).errors), /Deadline/);
  base.start = "2026-11-24T23:50:00+02:00";
  assert.throws(() => relativeClock(base, 600), /calendar day/);
  assert.ok(validateScenarioDraft(base, draft).errors.some((e) => e.path === "settings.durationSeconds"));
  base.start = "2026-11-24T02:50:01+02:00";
  assert.throws(() => relativeClock(base, 0), /zero seconds/);
});
