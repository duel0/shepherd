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
});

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
        sim.speed = speed;
        sentEvents = 0;
        broadcast(initMessage());
      }
    });
    socket.on("close", () => clients.delete(socket));
  });
});

let last = performance.now();
let sentEvents = 0;
setInterval(() => {
  const now = performance.now();
  sim.step((now - last) / 1000);
  last = now;
  broadcast({ type: "tick", t: sim.t, speed: sim.speed, vehicles: sim.snapshot() });
  if (sim.events.length > sentEvents) {
    broadcast({ type: "events", events: sim.events.slice(sentEvents) });
    sentEvents = sim.events.length;
  }
}, 1000 / TICK_HZ);

await app.listen({ port: PORT, host: "0.0.0.0" });
console.log(`SHEPHERD server on http://localhost:${PORT}  (ws: /ws)  scenario: ${scenario.name}`);
