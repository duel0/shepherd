import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionState, STALE_AFTER_MS } from "../src/connection";
import { history, useStore } from "../src/store";

test("an open socket is not live until a data update arrives", () => {
  assert.equal(connectionState(true, null, 100), "waiting");
  assert.equal(connectionState(false, 100, 101), "disconnected");
});

test("freshness expires on wall time even if simulation time stops", () => {
  const receivedAt = 100;
  assert.equal(connectionState(true, receivedAt, receivedAt + STALE_AFTER_MS - 1), "live");
  assert.equal(connectionState(true, receivedAt, receivedAt + STALE_AFTER_MS), "stale");
  assert.equal(connectionState(true, 20_000, 20_001), "live");
});

test("reinitialization clears previous data and waits for a new tick", () => {
  useStore.setState({ t: 999, lastTickAt: 123, selectedId: "selected", tab: "vehicle" });
  history.set("old", []);
  useStore.getState().apply({
    type: "init", scenario: { id: "test", name: "test", start: "2026-01-01T00:00:00Z" },
    sites: [], routes: {}, waterways: {}, events: [],
    graphics: { border: [], flot: [], routes: [], phaseLines: [], checkpoints: [] },
    plan: { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: null },
  });
  assert.equal(history.size, 0);
  assert.equal(useStore.getState().lastTickAt, null);
  assert.equal(useStore.getState().t, 0);
  assert.deepEqual(useStore.getState().vehicles, []);
  assert.equal(useStore.getState().tab, "vehicle");
  assert.equal(useStore.getState().selectedId, "selected");
  useStore.getState().apply({ type: "tick", t: 20, speed: 0, vehicles: [] });
  assert.equal(connectionState(true, useStore.getState().lastTickAt, performance.now()), "live");
});
