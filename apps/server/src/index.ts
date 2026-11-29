// Simulation and monitoring stay responsive while planning runs in a worker.
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { type ClientMessage, type GroupResult, type MonitorState, type PlanState, type ServerMessage, type ServerPayload } from "@shepherd/shared";
import { Simulation } from "./sim";
import { buildGraphics } from "./graphics";
import { createWorld, dataDir } from "./world";
import { PlannerHost } from "./planner-host";
import type { DecisionMessage, PlannerRequest } from "./planner-protocol";
import { executeBatch } from "./commands";
import { Monitor } from "./monitor";
import { ClientSchema } from "./client-schema";
import { CotFeed } from "./integration/cot";
import { CotExporter, cotDestination } from "./integration/cot-exporter";
import { AfterActionArchive } from "./integration/after-action";
import { ReviewStore } from "./integration/review-store";
import { ObservedReplanPolicy } from "./integration/replan-policy";
import { ScenarioRegistry } from "./scenario-builder/registry";
import { registerScenarioBuilder } from "./scenario-builder/routes";

const PORT = Number(process.env.PORT ?? 8787);
const cot = process.env.SHEPHERD_COT_URL ? new CotExporter(cotDestination(process.env.SHEPHERD_COT_URL)) : undefined;
const cotFeed = new CotFeed();
const afterAction = new AfterActionArchive();
const reviewStore = new ReviewStore(process.env.SHEPHERD_REVIEW_DIR ?? `${dataDir}reviews`);
let reviewSaveError: string | null = null;
let lastReviewSave = performance.now();
function saveReview() {
  return reviewStore.save(afterAction.snapshot(reviewInput())).then(() => { reviewSaveError = null; })
    .catch((error: Error) => { reviewSaveError = error.message; throw error; });
}
const world = createWorld();
const { roads, dem, waterways, sim: initialSim } = world;
let scenario = world.scenario;
const scenarioRegistry = new ScenarioRegistry(`${dataDir}scenarios`, process.env.SHEPHERD_GENERATED_SCENARIO_DIR ?? `${dataDir}scenarios/generated`);
let sim = initialSim;
let host = new PlannerHost();
let monitor = new Monitor();
let replanPolicy = new ObservedReplanPolicy();
let session = randomUUID();
let seq = 0, mutation = 0;
let busy = false;
let plannerStatus: MonitorState["planner"] = { state: "idle" };
let plan: PlanState = { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: sim.nextScriptT() };
let triggers = new Set<string>();
let decisions: DecisionMessage[] = [];
const groupRequests = new Map<string, { signature: string; result?: GroupResult }>();
let receipt: PlannerRequest["receipt"];
let lastPlanCheck = 0, lastRefresh = 0, sentEvents = 0;
let seeking = false, sentMonitor = "";
let lastSummary = 0, lastCot = 0;
let graphics = buildGraphics(scenario, roads, `${dataDir}graphics/frontier.json`);
const clients = new Set<WebSocket>();
const eventCursors = new WeakMap<WebSocket, number>();
/** exercise-control consoles: they also receive ground truth (never sent to operators) */
const instructors = new Set<WebSocket>();
function sendTruth() {
  if (!instructors.size) return;
  const data = JSON.stringify(envelope({ type: "truth", t: sim.t, vehicles: sim.truth(), script: sim.scriptState(), environment: sim.environment }));
  for (const ws of instructors) if (ws.readyState === ws.OPEN) ws.send(data);
}
function envelope(payload: ServerPayload): ServerMessage { return { ...payload, session, seq: ++seq }; }
function send(ws: WebSocket, payload: ServerPayload) {
  if (ws.readyState !== ws.OPEN) return;
  if (payload.type === "init") eventCursors.set(ws, sim.events.length);
  ws.send(JSON.stringify(envelope(payload)));
}
function broadcast(payload: ServerPayload) {
  const message = envelope(payload);
  if (payload.type === "events") {
    for (const ws of clients) if (ws.readyState === ws.OPEN) {
      // A newly connected client may already have these events in its init,
      // even when existing clients have not yet received the corresponding delta.
      const events = payload.events.filter((event) => event.id > (eventCursors.get(ws) ?? 0));
      if (events.length) {
        ws.send(JSON.stringify({ ...message, events }));
        eventCursors.set(ws, events[events.length - 1].id);
      }
    }
    return;
  }
  const data = JSON.stringify(message);
  for (const ws of clients) if (ws.readyState === ws.OPEN) {
    if (payload.type === "init") eventCursors.set(ws, sim.events.length);
    ws.send(data);
  }
}
function currentPlan(): PlanState {
  const frame = sim.observedFrame();
  return { ...plan, groupOrders: afterAction.groupCounts(session), tasks: frame.tasks, zones: frame.zones, environment: frame.environment, nextScriptT: sim.nextScriptT() };
}
function monitoring(): MonitorState { return { anomalies: monitor.state(), planner: plannerStatus }; }
function reviewInput() {
  return { session, t: sim.t, scenario: { id: scenario.id, name: scenario.name, start: scenario.start },
    events: sim.events, plan: currentPlan(), monitor: monitoring() };
}
function initMessage(): ServerPayload {
  return { type: "init", scenario: { id: scenario.id, name: scenario.name, start: scenario.start },
    sites: scenario.sites, routes: sim.routes(), waterways: Object.fromEntries(waterways),
    events: sim.events.filter((e) => e.source !== "simulation").slice(-50), graphics, plan: currentPlan(),
    t: sim.t, speed: sim.speed, vehicles: sim.snapshot(), monitor: monitoring() };
}
function pumpPlanner() {
  if (busy || seeking || plannerStatus.state === "error") return;
  if (!triggers.size && !decisions.length && !receipt && performance.now() - lastRefresh < 500) return;
  const generation = session, epoch = mutation, requestHost = host;
  const causes = [...triggers]; triggers.clear();
  const acknowledgment = receipt; receipt = undefined;
  const decision = acknowledgment ? undefined : decisions.shift();
  busy = true;
  plannerStatus = { ...plannerStatus, state: "busy", detail: undefined };
  lastRefresh = performance.now();
  void requestHost.request({ frame: sim.observedFrame(), triggers: causes, decision, receipt: acknowledgment }).then((reply) => {
    if (session !== generation) return;
    if (mutation !== epoch && !reply.intents.length && !reply.groupResult) { triggers.add("state changed during calculation"); return; }
    plan = reply.plan;
    for (const event of reply.events) if (event.vehicle === "SHEPHERD" || event.vehicle === "OPERATOR") sim.emit(event.vehicle, event.severity, event.code, event.text);
    if (reply.intents.length) {
      if (reply.groupResult) {
        for (const item of reply.groupResult.results) {
          const intent = reply.intents.find((i) => i.vehicle === item.vehicle);
          if (!intent || item.state === "rejected") continue;
          const accepted = mutation !== epoch ? { ok: false, detail: "Situation changed; review and send again" } : executeBatch(sim, [intent]);
          if (!accepted.ok) { item.state = "rejected"; item.detail = accepted.detail ?? "Order rejected"; }
          else monitor.manage(item.vehicle, sim.t);
        }
      } else receipt = mutation !== epoch
        ? { ok: false, detail: "World changed during decision review; request a fresh proposal" }
        : executeBatch(sim, reply.intents);
      if (receipt && !receipt.ok) { sim.emit("SHEPHERD", "warn", "decision", receipt.detail ?? "Command rejected"); triggers.add("command dispatch failed"); }
      else if (!reply.groupResult) for (const intent of reply.intents) monitor.manage(intent.vehicle, sim.t);
      mutation++;
    }
    if (reply.groupResult) {
      for (const item of reply.groupResult.results) sim.emit("OPERATOR", item.state === "rejected" ? "warn" : "info", "decision",
        `${item.vehicle}: ${reply.groupResult.action}${item.task ? ` ${item.task}` : ""} — ${item.detail}`, "operator");
      reply.groupResult.unassignedTasks = [...new Set([...reply.groupResult.unassignedTasks, ...reply.groupResult.results.filter((r) => r.state === "rejected" && r.task).map((r) => r.task!)])];
      broadcast({ type: "group-result", result: reply.groupResult });
      const cached = groupRequests.get(reply.groupResult.requestId);
      if (cached) cached.result = structuredClone(reply.groupResult);
      afterAction.recordGroup(reply.groupResult, sim.t);
      receipt = { ok: true, groupResult: reply.groupResult };
      triggers.add("operator group orders reviewed");
    }
    plannerStatus = { state: "idle", lastCompletedAt: Date.now() };
    afterAction.capture(reviewInput());
    broadcast({ type: "plan", plan: currentPlan() });
    broadcast({ type: "routes", routes: sim.routes() });
  }).catch((error: Error) => {
    if (session !== generation) return;
    plannerStatus = { state: "error", detail: error.message };
    decisions = [];
    sim.emit("SHEPHERD", "warn", "plan", error.message);
  }).finally(() => {
    if (session !== generation) return;
    busy = false;
    if (receipt || triggers.size || decisions.length) pumpPlanner();
  });
}
function afterStep() {
  for (const trigger of sim.triggers.splice(0)) triggers.add(trigger);
  for (const trigger of replanPolicy.update(sim.observedFrame())) triggers.add(trigger);
  if (sim.t - lastPlanCheck >= 20) { triggers.add("periodic check"); lastPlanCheck = sim.t; }
  monitor.update(sim.snapshot(), sim.t);
  afterAction.capture(reviewInput());
  if (performance.now() - lastReviewSave >= 5000) {
    lastReviewSave = performance.now();
    void saveReview().catch((error: Error) => app.log.warn({ err: error }, "Review autosave failed"));
  }
  const state = monitoring(), key = JSON.stringify(state);
  if (key !== sentMonitor) { sentMonitor = key; broadcast({ type: "monitor", monitor: state }); }
  if (sim.events.length > sentEvents) {
    broadcast({ type: "events", events: sim.events.slice(sentEvents).filter((e) => e.source !== "simulation") });
    sentEvents = sim.events.length;
  }
  if (performance.now() - lastSummary >= 500) {
    lastSummary = performance.now();
    broadcast({ type: "plan", plan: currentPlan() });
  }
  if (cot && performance.now() - lastCot >= 1000) {
    lastCot = performance.now();
    cot.publish(cotFeed.build({ session, t: sim.t, vehicles: sim.snapshot(), plan: currentPlan() }));
  }
  pumpPlanner();
}
const app = Fastify({ logger: { level: "warn" } });
await app.register(cors, { origin: true });
await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
app.get("/api/scenarios", async () => ({ current: scenario.id, scenarios: scenarioRegistry.list() }));
const scenarioBuilder = registerScenarioBuilder(app, scenarioRegistry, () => session);
app.get("/api/health", async () => ({ ok: true, session, t: sim.t, vehicles: sim.snapshot().length, planner: plannerStatus }));
app.get("/api/state", async () => ({ schema: "shepherd.state/v1", session, t: sim.t, speed: sim.speed, vehicles: sim.snapshot(), plan: currentPlan(), monitor: monitoring() }));
app.get("/api/fleet", async () => ({ session, t: sim.t, vehicles: sim.snapshot() }));
app.get("/api/plan", async () => ({ session, t: sim.t, plan: currentPlan() }));
app.get("/api/tasks", async () => ({ session, t: sim.t, tasks: sim.observedFrame().tasks }));
app.get("/api/integration", async () => ({ cot: cot?.status() ?? { enabled: false } }));
app.get("/api/after-action", async () => afterAction.snapshot(reviewInput()));
app.post("/api/after-action/save", async (request, reply) => {
  if ((request.body as { session?: unknown } | null)?.session !== session) return reply.code(409).send({ error: "Session changed; refresh the review" });
  const snapshot = afterAction.snapshot(reviewInput());
  await reviewStore.save(snapshot);
  reviewSaveError = null;
  return { session: snapshot.session, saved: true };
});
app.get("/api/reviews", async () => ({ reviews: await reviewStore.list(), saveError: reviewSaveError }));
app.get<{ Params: { session: string } }>("/api/reviews/:session", async (request, reply) => {
  const review = await reviewStore.load(request.params.session);
  return review ?? reply.code(404).send({ error: "Saved review not found" });
});
app.register(async (f) => {
  f.get("/ws", { websocket: true }, (socket, req) => {
    clients.add(socket);
    if (new URL(req.url, "http://local").searchParams.get("role") === "instructor") instructors.add(socket);
    send(socket, initMessage());
    if (instructors.has(socket)) sendTruth();
    socket.on("message", async (raw) => {
      let parsed: ReturnType<typeof ClientSchema.safeParse>;
      try { parsed = ClientSchema.safeParse(JSON.parse(String(raw))); } catch { send(socket, { type: "error", message: "Invalid JSON" }); return; }
      if (!parsed.success) { send(socket, { type: "error", message: "Invalid command" }); return; }
      if (parsed.data.session !== session) { send(socket, { type: "error", message: "Session changed. Review the current state." }); return; }
      const msg = parsed.data as ClientMessage;
      try {
        if (msg.type === "setSpeed") sim.speed = msg.speed;
        if (msg.type === "reset") {
          // Validate and construct before changing the running exercise or closing its planner.
          const nextScenario = msg.scenario ? scenarioRegistry.load(msg.scenario) : scenario;
          const nextSim = new Simulation(nextScenario, roads, dem, waterways);
          const nextGraphics = buildGraphics(nextScenario, roads, `${dataDir}graphics/frontier.json`);
          void saveReview().catch((error: Error) => app.log.warn({ err: error }, "Previous review save failed"));
          const speed = sim.speed;
          host.close(); host = new PlannerHost();
          scenario = nextScenario; graphics = nextGraphics;
          sim = nextSim; sim.speed = speed;
          monitor = new Monitor(); session = randomUUID(); seq = 0; mutation++;
          scenarioBuilder.invalidateSession();
          replanPolicy = new ObservedReplanPolicy();
          busy = false; seeking = false; receipt = undefined; decisions = []; triggers = new Set(["reset"]);
          groupRequests.clear();
          plannerStatus = { state: "idle" }; plan = { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: sim.nextScriptT() };
          lastPlanCheck = 0; sentEvents = sim.events.length;
          broadcast(initMessage());
        }
        if (msg.type === "seek" && msg.t > sim.t) {
          if (seeking) return;
          seeking = true; mutation++;
          const generation = session;
          while (session === generation && sim.t < msg.t) {
            sim.seek(Math.min(msg.t, sim.t + 30));
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (session !== generation) return;
          seeking = false; mutation++; triggers.add("fast-forward completed");
          broadcast(initMessage());
          // The snapshot already contains these events. Do not replay them as a delta.
          sentEvents = sim.events.length;
        }
        if (msg.type === "inject") { sim.inject(msg.injection); mutation++; }
        if (msg.type === "fire-script") { sim.fireScript(msg.index); mutation++; sendTruth(); }
        if (msg.type === "acknowledge-anomaly") monitor.acknowledge(msg.id, sim.t);
        if (msg.type === "retry-planner") { plannerStatus = { state: "idle" }; triggers.add("worker restarted"); }
        if (["decide", "approve-all", "decide-issue", "remove-constraint", "set-authority", "group-command"].includes(msg.type)) {
          if (decisions.length >= 16 || plannerStatus.state === "error" || seeking) { send(socket, { type: "error", message: "Planner unavailable. Review again after recovery." }); return; }
          if (msg.type === "group-command") {
            if (msg.action === "assign" && !msg.tasks?.length) { send(socket, { type: "error", message: "Select at least one pending delivery" }); return; }
            const signature = JSON.stringify(msg), cached = groupRequests.get(msg.requestId);
            if (cached) {
              if (cached.signature !== signature) send(socket, { type: "error", message: "Order identifier already used for different commands" });
              else if (cached.result) send(socket, { type: "group-result", result: cached.result });
              else send(socket, { type: "error", message: "These orders are already being processed" });
              return;
            }
            groupRequests.set(msg.requestId, { signature });
            if (groupRequests.size > 500) groupRequests.delete(groupRequests.keys().next().value!);
          }
          decisions.push(msg as DecisionMessage);
        }
        afterStep();
      } catch (error) { send(socket, { type: "error", message: error instanceof Error ? error.message : "Command failed" }); }
    });
    socket.on("close", () => { clients.delete(socket); instructors.delete(socket); });
  });
});
let last = performance.now();
const timer = setInterval(() => {
  const now = performance.now();
  if (!seeking) sim.step(Math.min((now - last) / 1000, 1));
  last = now;
  broadcast({ type: "tick", t: sim.t, speed: sim.speed, vehicles: sim.snapshot() });
  sendTruth();
  afterStep();
}, 100);
app.addHook("onClose", async () => { clearInterval(timer); host.close(); cot?.close(); scenarioBuilder.close(); await saveReview(); await reviewStore.flush(); });
const address = await app.listen({ port: PORT, host: "0.0.0.0" });
afterAction.capture(reviewInput());
console.log(`SHEPHERD game on ${address} (ws: /ws)`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void app.close().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); }); });
