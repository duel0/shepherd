import { test } from "node:test";
import assert from "node:assert/strict";
import { PlannerHost } from "../src/planner-host";
import { createWorld } from "../src/world";

const fixture = new URL("./fixtures/protocol-worker.mjs", import.meta.url);
const input = (mode = "echo") => ({ frame: createWorld().sim.observedFrame(), triggers: [mode] });

test("structured-clone failure releases the pending request immediately", async () => {
  const host = new PlannerHost(2000, fixture);
  try {
    const valid = input();
    const frame = { ...valid.frame, uncloneable: () => {} };
    await assert.rejects(host.request({ ...valid, frame }), /clon/i);
    const recovered = await host.request(valid);
    assert.equal(recovered.plan.nextScriptT, null, "a failed postMessage must not leave the host busy");
  } finally { host.close(); }
});

test("worker startup failure is a rejected request rather than a synchronous throw", async () => {
  const host = new PlannerHost(2000, new URL("https://invalid.example/worker.mjs"));
  try {
    let request: ReturnType<PlannerHost["request"]> | undefined;
    assert.doesNotThrow(() => { request = host.request(input()); });
    await assert.rejects(request!, /URL|scheme|filename/i);
  } finally { host.close(); }
});

for (const mode of ["null", "malformed", "unknown-intent", "malformed-events", "exit"]) {
  test(`worker ${mode} failure preserves the last good checkpoint for recovery`, async () => {
    const host = new PlannerHost(2000, fixture);
    try {
      const previous = await host.request(input());
      await assert.rejects(host.request(input(mode)), mode === "exit" ? /stopped/i : /invalid planner reply/i);
      const recovered = await host.request(input());
      assert.deepEqual((recovered.checkpoint as { restored: unknown }).restored, previous.checkpoint);
      assert.equal(recovered.intents.length, 0);
    } finally { host.close(); }
  });
}

test("concurrent requests are rejected without disturbing the active request; close permits recovery", async () => {
  const host = new PlannerHost(2000, fixture);
  try {
    const active = host.request(input("hang"));
    const stopped = assert.rejects(active, /stopped/);
    await assert.rejects(host.request(input()), /busy/);
    host.close(); await stopped;
    assert.ok(await host.request(input()));
  } finally { host.close(); }
});

test("wrong request IDs cannot complete the active job or poison its checkpoint", async () => {
  const host = new PlannerHost(1000, fixture);
  try {
    const good = await host.request(input());
    await assert.rejects(host.request(input("wrong-id")), /timed out/i);
    const recovered = await host.request(input());
    assert.deepEqual((recovered.checkpoint as { restored: unknown }).restored, good.checkpoint);
  } finally { host.close(); }
});
