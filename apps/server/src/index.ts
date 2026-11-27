// Simulation and monitoring stay responsive while planning runs in a worker.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { ScenarioSchema, type ClientMessage, type MonitorState, type PlanState, type ServerMessage, type ServerPayload } from "@shepherd/shared";
import { Simulation } from "./sim";
import { buildGraphics } from "./graphics";
import { createWorld, dataDir } from "./world";
import { PlannerHost } from "./planner-host";
import type { DecisionMessage } from "./planner-protocol";
import { executeBatch } from "./commands";
import { Monitor } from "./monitor";
import { ClientSchema } from "./client-schema";

const PORT = Number(process.env.PORT ?? 8787);
const world = createWorld();
const { roads, dem, waterways, sim: initialSim } = world;
let scenario = world.scenario;
/** Scenarios that can be loaded at reset (data/scenarios/*.json; the eval/ folder is for tests). */
function listScenarios() {
  return readdirSync(`${dataDir}scenarios`).filter((f) => f.endsWith(".json")).map((f) => {
    const s = JSON.parse(readFileSync(`${dataDir}scenarios/${f}`, "utf8"));
    return { id: f.replace(/\.json$/, ""), name: s.name as string, vehicles: (s.vehicles as unknown[]).length };
  });
}
let sim = initialSim;
let host = new PlannerHost();
let monitor = new Monitor();
let session = randomUUID();
let seq = 0, mutation = 0;
let busy = false;
let plannerStatus: MonitorState["planner"] = { state: "idle" };
let plan: PlanState = { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: sim.nextScriptT() };
let triggers = new Set<string>();
let decisions: DecisionMessage[] = [];
let receipt: { ok: boolean; detail?: string } | undefined;
let lastPlanCheck = 0, lastRefresh = 0, sentEvents = 0;
let seeking = false, sentMonitor = "";
let lastSummary = 0;
const graphics = buildGraphics(scenario, roads, `${dataDir}graphics/frontier.json`);
const clients = new Set<WebSocket>();
/** exercise-control consoles: they also receive ground truth (never sent to operators) */
const instructors = new Set<WebSocket>();
function sendTruth() {
  if (!instructors.size) return;
  const data = JSON.stringify(envelope({ type: "truth", t: sim.t, vehicles: sim.truth(), script: sim.scriptState(), environment: sim.environment }));
  for (const ws of instructors) if (ws.readyState === ws.OPEN) ws.send(data);
}
function envelope(payload: ServerPayload): ServerMessage { return { ...payload, session, seq: ++seq }; }
function send(ws: WebSocket, payload: ServerPayload) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(envelope(payload))); }
function broadcast(payload: ServerPayload) {
  const data = JSON.stringify(envelope(payload));
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
}
function currentPlan(): PlanState {
  const frame = sim.observedFrame();
  return { ...plan, tasks: frame.tasks, zones: frame.zones, environment: frame.environment, nextScriptT: sim.nextScriptT() };
}
function monitoring(): MonitorState { return { anomalies: monitor.state(), planner: plannerStatus }; }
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
    if (mutation !== epoch && !reply.intents.length) { triggers.add("state changed during calculation"); return; }
    plan = reply.plan;
    for (const event of reply.events) if (event.vehicle === "SHEPHERD" || event.vehicle === "OPERATOR") sim.emit(event.vehicle, event.severity, event.code, event.text);
    if (reply.intents.length) {
      receipt = mutation !== epoch
        ? { ok: false, detail: "World changed during decision review; request a fresh proposal" }
        : executeBatch(sim, reply.intents);
      if (!receipt.ok) { sim.emit("SHEPHERD", "warn", "decision", receipt.detail ?? "Command rejected"); triggers.add("command dispatch failed"); }
      else for (const intent of reply.intents) monitor.manage(intent.vehicle, sim.t);
      mutation++;
    }
    plannerStatus = { state: "idle", lastCompletedAt: Date.now() };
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
  if (sim.t - lastPlanCheck >= 20) { triggers.add("periodic check"); lastPlanCheck = sim.t; }
  monitor.update(sim.snapshot(), sim.t);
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
  pumpPlanner();
}
const app = Fastify({ logger: { level: "warn" } });
await app.register(cors, { origin: true });
await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
app.get("/api/scenarios", async () => ({ current: scenario.id, scenarios: listScenarios() }));
app.get("/api/health", async () => ({ ok: true, session, t: sim.t, vehicles: sim.snapshot().length, planner: plannerStatus }));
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
          const speed = sim.speed;
          host.close(); host = new PlannerHost();
          if (msg.scenario && msg.scenario !== scenario.id) {
            if (!listScenarios().some((x) => x.id === msg.scenario)) { send(socket, { type: "error", message: `Unknown scenario ${msg.scenario}` }); return; }
            scenario = ScenarioSchema.parse(JSON.parse(readFileSync(`${dataDir}scenarios/${msg.scenario}.json`, "utf8")));
          }
          sim = new Simulation(scenario, roads, dem, waterways); sim.speed = speed;
          monitor = new Monitor(); session = randomUUID(); seq = 0; mutation++;
          busy = false; seeking = false; receipt = undefined; decisions = []; triggers = new Set(["reset"]);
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
        }
        if (msg.type === "inject") { sim.inject(msg.injection); mutation++; }
        if (msg.type === "fire-script") { sim.fireScript(msg.index); mutation++; sendTruth(); }
        if (msg.type === "acknowledge-anomaly") monitor.acknowledge(msg.id, sim.t);
        if (msg.type === "retry-planner") { plannerStatus = { state: "idle" }; triggers.add("worker restarted"); }
        if (["decide", "approve-all", "decide-issue", "remove-constraint", "set-authority"].includes(msg.type)) {
          if (decisions.length >= 16 || plannerStatus.state === "error" || seeking) { send(socket, { type: "error", message: "Planner unavailable. Review again after recovery." }); return; }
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
app.addHook("onClose", async () => { clearInterval(timer); host.close(); });
const address = await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(`SHEPHERD game on ${address} (ws: /ws)`);
