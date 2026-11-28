import { test } from "node:test";
import assert from "node:assert/strict";
import { useStore } from "../src/store";
import type { ServerMessage, SimEvent } from "@shepherd/shared";
import { AlertSoundPolicy } from "../src/alertSound";
test("multi-selection toggles membership, caps groups and binds receipts to the active request", () => {
  const store = useStore.getState();
  store.select("one"); store.select("two", true); store.select("one", true);
  assert.deepEqual(useStore.getState().selectedIds, ["two"]);
  store.selectMany(Array.from({ length: 210 }, (_, i) => String(i)));
  assert.equal(useStore.getState().selectedIds.length, 200);
  useStore.setState({ groupRequestId: "expected", groupResult: null });
  store.apply({ type: "group-result", result: { requestId: "old", action: "rtb", results: [], unassignedTasks: [] } });
  assert.equal(useStore.getState().groupResult, null);
  store.apply({ type: "group-result", result: { requestId: "expected", action: "rtb", results: [], unassignedTasks: [] } });
  assert.equal(useStore.getState().groupResult?.requestId, "expected");
  store.select(null); assert.deepEqual(useStore.getState().selectedIds, []);
});

test("session initialization is atomic for sound subscribers and new critical requests still sound after reset", () => {
  useStore.setState({ session: null, sequence: -1, events: [], monitor: null });
  const policy = new AlertSoundPolicy(), tones: string[] = [], observations: { session: string | null; eventId?: number }[] = [];
  const stop = useStore.subscribe((s) => {
    observations.push({ session: s.session, eventId: s.events.at(-1)?.id });
    const tone = policy.update(s.session, s.monitor?.anomalies ?? [], 10000, true, s.events);
    if (tone) tones.push(tone);
  });
  const event = (id: number, critical = false): SimEvent => ({ id, t: 0, vehicle: "TEST", text: "Request", severity: critical ? "crit" : "info", code: "new-task", source: "telemetry" });
  const init = (session: string, events: SimEvent[]): ServerMessage => ({ type: "init", session, seq: 1,
    scenario: { id: "test", name: "test", start: "2026-01-01T00:00:00Z" }, sites: [], routes: {}, waterways: {}, events,
    graphics: { border: [], flot: [], routes: [], phaseLines: [], checkpoints: [] },
    plan: { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: null }, monitor: { anomalies: [], planner: { state: "idle" } } });
  try {
    useStore.getState().apply(init("old", [event(100)]));
    useStore.getState().apply(init("new", [event(1)]));
    useStore.getState().apply({ type: "events", session: "new", seq: 2, events: [event(2, true)] });
    assert.deepEqual(tones, ["crit"]);
    assert.ok(!observations.some((s) => s.session === "new" && s.eventId === 100));
  } finally { stop(); }
});
