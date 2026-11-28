import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { ScenarioBuilderService } from "../src/scenario-builder/service";
import { registerScenarioBuilder } from "../src/scenario-builder/routes";
import type { ScenarioProvider } from "../src/scenario-builder/providers";
import { scenarioFixture } from "./scenario-builder-fixture";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
test("generation only proposes; validation and save do not change the base or exercise session", async (t) => {
  const { base, draft, registry } = scenarioFixture(t);
  const original = structuredClone(base);
  const provider: ScenarioProvider = { name: "codex", generate: async (ctx) => ({ events: ctx.draft.events, explanation: "One fault", model: "mock" }) };
  const service = new ScenarioBuilderService(registry, provider, () => "session"); t.after(() => service.close());
  const job = service.start(draft, "Generate a fault"); await flush();
  const ready = service.get(job.id); assert.equal(ready.status, "ready");
  assert.equal(ready.revision, 0); assert.equal(ready.draftId, draft.id);
  const saved = service.save({ ...draft, revision: 1 }, [job.id]);
  assert.equal(saved.metadata.generations[0].provider, "codex"); assert.equal(saved.metadata.generations[0].model, "mock");
  assert.equal(saved.metadata.generations[0].prompt, "Generate a fault");
  assert.deepEqual(registry.load(base.id), original);
  assert.deepEqual(base, original);
  assert.equal(service.get(job.id).session, "session");
  assert.throws(() => service.save({ ...draft, baseHash: "0".repeat(64) }, []), /Base scenario changed/);
  assert.throws(() => service.save({ ...draft, events: [{ ...draft.events[0], vehicle: "missing" }] }, []), /validation errors/);
  assert.throws(() => service.save({ ...draft, id: "00000000-0000-4000-8000-000000000000" }, [job.id]), /does not match/);
});

test("cancel, timeout and reset reject late provider output, with only one active SDK job", async (t) => {
  const { draft, registry } = scenarioFixture(t);
  let finish!: (value: any) => void; let signal!: AbortSignal; let session = "first";
  const provider: ScenarioProvider = { name: "claude", generate: async (_ctx, s) => { signal = s; return new Promise((resolve) => finish = resolve); } };
  const service = new ScenarioBuilderService(registry, provider, () => session, 15); t.after(() => service.close());
  let job = service.start(draft, "Generate"); await flush();
  assert.throws(() => service.start(draft, "Concurrent"), /Another generation/);
  service.cancel(job.id); assert.equal(signal.aborted, true);
  finish({ events: draft.events, explanation: "Late" }); await flush();
  assert.equal(service.get(job.id).status, "cancelled"); assert.equal(service.get(job.id).proposal, undefined);
  job = service.start(draft, "Timeout"); await new Promise((r) => setTimeout(r, 30));
  assert.equal(service.get(job.id).status, "timed-out"); assert.equal(signal.aborted, true);
  assert.throws(() => service.start(draft, "Overlap after timeout"), /Another generation/);
  finish({ events: draft.events, explanation: "Late" }); await flush();
  assert.equal(service.get(job.id).proposal, undefined);
  job = service.start(draft, "Reset during generation"); await flush();
  session = "second"; service.invalidateSession(); finish({ events: draft.events, explanation: "Old session" }); await flush();
  assert.throws(() => service.get(job.id), /expired/);
});

test("malformed provider data fails, while semantic errors are editable and cannot be saved", async (t) => {
  const { draft, registry } = scenarioFixture(t);
  let output: any = { events: [{ kind: "unsupported" }], explanation: "bad" };
  const service = new ScenarioBuilderService(registry, { name: "codex", generate: async () => output }, () => "session"); t.after(() => service.close());
  let job = service.start(draft, "Generate"); await flush();
  assert.equal(service.get(job.id).status, "failed"); assert.match(service.get(job.id).error!, /invalid structured output/);
  output = { events: [{ ...draft.events[0], vehicle: "missing" }], explanation: "Needs repair" };
  job = service.start(draft, "Generate"); await flush();
  const result = service.get(job.id); assert.equal(result.status, "ready"); assert.ok(result.validation!.errors.length);
  assert.throws(() => service.save({ ...draft, events: result.proposal!.events }, [job.id]), /validation errors/);
  assert.throws(() => new ScenarioBuilderService(registry, undefined, () => "session").start(draft, "Generate"), /disabled/);
});

test("builder HTTP API protects sessions and origins, and works without AI", async (t) => {
  const { draft, registry, base } = scenarioFixture(t);
  const app = Fastify(); let session = "first";
  const service = registerScenarioBuilder(app, registry, () => session, { env: { SHEPHERD_SCENARIO_PROVIDER: "disabled" } });
  t.after(async () => { service.close(); await app.close(); });
  const headers = { "x-shepherd-session": session, origin: "http://localhost:5174" };
  assert.equal((await app.inject({ url: "/api/scenario-builder/config" })).statusCode, 409);
  assert.equal((await app.inject({ url: "/api/scenario-builder/config", headers, remoteAddress: "192.168.1.2" })).statusCode, 403);
  assert.equal((await app.inject({ url: "/api/scenario-builder/config", headers: { ...headers, origin: "https://unrelated.test" } })).statusCode, 403);
  assert.equal((await app.inject({ url: "/api/scenario-builder/config", headers })).json().provider, "disabled");
  const generation = await app.inject({ method: "POST", url: "/api/scenario-builder/jobs", headers, payload: { draft, instruction: "Generate" } });
  assert.equal(generation.statusCode, 503);
  const validation = await app.inject({ method: "POST", url: "/api/scenario-builder/validate", headers, payload: { draft } });
  assert.equal(validation.statusCode, 200); assert.equal(validation.json().errors.length, 0);
  const saved = await app.inject({ method: "POST", url: "/api/scenario-builder/save", headers, payload: { draft, generationIds: [] } });
  assert.equal(saved.statusCode, 200);
  const loaded = await app.inject({ url: `/api/scenario-builder/saved/${saved.json().id}`, headers });
  assert.equal(loaded.statusCode, 200); assert.deepEqual(loaded.json().scenario.vehicles, base.vehicles);
  session = "second"; service.invalidateSession();
  assert.equal((await app.inject({ method: "POST", url: "/api/scenario-builder/save", headers, payload: { draft } })).statusCode, 409);
});

test("HTTP generation contract exposes a proposal and supports explicit cancellation", async (t) => {
  const { draft, registry } = scenarioFixture(t);
  const app = Fastify();
  const provider: ScenarioProvider = { name: "claude", generate: async (context, signal) => {
    if (context.instruction === "Wait") await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true }));
    return { events: draft.events, explanation: "Mock proposal" };
  } };
  const service = registerScenarioBuilder(app, registry, () => "session", { provider, env: {} });
  t.after(async () => { service.close(); await app.close(); });
  const headers = { "x-shepherd-session": "session" };
  const response = await app.inject({ method: "POST", url: "/api/scenario-builder/jobs", headers, payload: { draft, instruction: "Generate" } });
  assert.equal(response.statusCode, 202); await flush();
  const result = await app.inject({ url: `/api/scenario-builder/jobs/${response.json().id}`, headers });
  assert.equal(result.json().status, "ready"); assert.deepEqual(result.json().proposal.events, draft.events);
  const waiting = await app.inject({ method: "POST", url: "/api/scenario-builder/jobs", headers, payload: { draft, instruction: "Wait" } });
  const cancelled = await app.inject({ method: "DELETE", url: `/api/scenario-builder/jobs/${waiting.json().id}`, headers });
  assert.equal(cancelled.json().status, "cancelled"); await flush();
});
