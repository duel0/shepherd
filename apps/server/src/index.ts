// SHEPHERD server: runs the simulation and streams state to browsers over WebSocket.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { ScenarioSchema, type ClientMessage, type ServerMessage } from "@shepherd/shared";
import { Roads } from "./roads";
import { Simulation } from "./sim";
import { Dem } from "./dem";
import { buildGraphics } from "./graphics";
import { Planner } from "./planner";

const PORT = Number(process.env.PORT ?? 8787);
const TICK_HZ = 10;
const dataDir = fileURLToPath(new URL("../../../data/", import.meta.url));
const scenarioFile = process.env.SCENARIO ?? "scenarios/lt-brigade45-0310.json";

const roads = new Roads(`${dataDir}roads.json`);
const dem = new Dem(`${dataDir}dem`);
const waterways = new Map<string, [number, number][]>(
  readdirSync(`${dataDir}water`).filter((f) => f.endsWith(".json"))
    .map((f) => { const w = JSON.parse(readFileSync(`${dataDir}water/${f}`, "utf8")); return [w.name, w.path]; }),
);
const scenario = ScenarioSchema.parse(JSON.parse(readFileSync(`${dataDir}${scenarioFile}`, "utf8")));
let sim = new Simulation(scenario, roads, dem, waterways);
let planner = new Planner(sim);
const graphics = buildGraphics(scenario, roads, `${dataDir}graphics/frontier.json`);

const clients = new Set<WebSocket>();
const send = (ws: WebSocket, msg: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
const broadcast = (msg: ServerMessage) => {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
};
const initMessage = (): ServerMessage => ({
  type: "init",
  scenario: { id: scenario.id, name: scenario.name, start: scenario.start },
  sites: scenario.sites,
  routes: sim.routes(),
  waterways: Object.fromEntries(waterways),
  events: sim.events.slice(-50),
  graphics,
  plan: planner.state(),
});

/** Run the planner on whatever changed; broadcast plan/routes/events if anything moved. */
let lastPlanCheck = 0;
let sentPlan = "";
let sentEvents = 0;
function afterStep(force = false) {
  if (sim.triggers.length) {
    const triggers = sim.triggers;
    sim.triggers = [];
    planner.run(triggers);
  } else if (sim.t - lastPlanCheck >= 20) {
    planner.run(["periodic check"]);
  }
  if (sim.t - lastPlanCheck >= 20) lastPlanCheck = sim.t;
  const version = `${sim.planVersion}:${planner.version}:${planner.progressKey()}`;
  if (force || version !== sentPlan) {
    sentPlan = version;
    broadcast({ type: "plan", plan: planner.state() });
    broadcast({ type: "routes", routes: sim.routes() });
  }
  if (sim.events.length > sentEvents) {
    broadcast({ type: "events", events: sim.events.slice(sentEvents) });
    sentEvents = sim.events.length;
  }
}

const app = Fastify({ logger: { level: "warn" } });
await app.register(cors, { origin: true });
await app.register(websocket);

app.get("/api/health", async () => ({ ok: true, t: sim.t, vehicles: sim.snapshot().length }));

app.register(async (f) => {
  f.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    send(socket, initMessage());
    socket.on("message", (raw) => {
      let msg: ClientMessage;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (msg.type === "setSpeed") sim.speed = Math.max(0, Math.min(120, msg.speed));
      if (msg.type === "reset") {
        const speed = sim.speed;
        sim = new Simulation(scenario, roads, dem, waterways);
        planner = new Planner(sim);
        sim.speed = speed;
        sentEvents = 0;
        lastPlanCheck = 0;
        broadcast(initMessage());
        sentEvents = sim.events.length;
      }
      if (msg.type === "seek" && msg.t > sim.t) {
        // Step in one-second increments so every scripted event and failsafe fires in order.
        while (sim.t < msg.t) {
          sim.seek(Math.min(msg.t, sim.t + 1));
          if (sim.triggers.length) { const tr = sim.triggers; sim.triggers = []; planner.run(tr); lastPlanCheck = sim.t; }
          else if (sim.t - lastPlanCheck >= 20) { planner.run(["periodic check"]); lastPlanCheck = sim.t; }
        }
        broadcast(initMessage());
        sentEvents = sim.events.length;
        afterStep(true);
      }
      if (msg.type === "decide") planner.decide(msg.proposalId, msg.changeId, msg.action, msg.override, msg.alternative);
      if (msg.type === "approve-all") planner.approveAll(msg.proposalId);
      if (msg.type === "decide-issue") planner.decideIssue(msg.proposalId, msg.issueId, msg.action, msg.override);
      if (msg.type === "inject") { sim.inject(msg.injection); afterStep(true); }
      if (msg.type === "remove-constraint") planner.removeConstraint(msg.id);
      if (msg.type === "decide" || msg.type === "approve-all" || msg.type === "decide-issue" || msg.type === "remove-constraint") afterStep(true);
    });
    socket.on("close", () => clients.delete(socket));
  });
});

let last = performance.now();
setInterval(() => {
  const now = performance.now();
  sim.step((now - last) / 1000);
  last = now;
  broadcast({ type: "tick", t: sim.t, speed: sim.speed, vehicles: sim.snapshot() });
  afterStep();
}, 1000 / TICK_HZ);

await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(`SHEPHERD server on http://localhost:${PORT}  (ws: /ws)  scenario: ${scenario.name}`);
