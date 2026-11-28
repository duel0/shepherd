import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anomaly, SimEvent } from "@shepherd/shared";
import { AlertSoundPolicy } from "../src/alertSound";

const alert = (id: string, severity: "warn" | "crit" = "warn") => ({ id, severity, state: "open" } as Anomaly);
test("sound ignores initial/replayed alerts and acknowledged updates, but signals new episodes and escalation", () => {
  const policy = new AlertSoundPolicy();
  assert.equal(policy.update("one", [alert("old")], 0, true), null);
  assert.equal(policy.update("one", [alert("old"), alert("new")], 1, true), "warn");
  assert.equal(policy.update("one", [alert("old"), alert("new")], 100, true), null);
  assert.equal(policy.update("one", [alert("old"), alert("new", "crit")], 101, true), "crit");
  assert.equal(policy.update("one", [{ ...alert("ack"), state: "acknowledged" }], 8000, true), null);
});
test("urgent requests and rejected orders notify once; hidden exercise events never sound", () => {
  const policy = new AlertSoundPolicy();
  const event = (id: number, code: SimEvent["code"], source: SimEvent["source"] = "telemetry") => ({ id, code, source, severity: "crit" } as SimEvent);
  policy.update("one", [], 0, true, [event(1, "new-task")]);
  assert.equal(policy.update("one", [], 1, true, [event(1, "new-task"), event(2, "new-task")]), "crit");
  assert.equal(policy.update("one", [], 4000, true, [event(2, "new-task")]), null);
  assert.equal(policy.update("one", [], 5000, true, [event(3, "decision", "simulation")]), null);
  assert.equal(policy.update("one", [], 6000, true, [event(4, "decision", "operator")]), "crit");
});
test("200 alerts coalesce to critical; cooldown, mute and reset never replay a backlog", () => {
  const policy = new AlertSoundPolicy();
  policy.update("one", [], 0, true);
  const many = Array.from({ length: 200 }, (_, i) => alert(String(i), i === 150 ? "crit" : "warn"));
  assert.equal(policy.update("one", many, 1, true), "crit");
  assert.equal(policy.update("one", [...many, alert("more")], 100, true), null);
  assert.equal(policy.update("one", [...many, alert("more")], 5000, true), null);
  assert.equal(policy.update("one", [alert("muted")], 9000, false), null);
  assert.equal(policy.update("one", [alert("muted")], 10000, true), null);
  assert.equal(policy.update("two", [alert("reset")], 15000, true), null);
});
