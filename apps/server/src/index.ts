// Simulation and monitoring stay responsive while planning runs in a worker.
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { DEMO_PRINCIPALS, type ClientMessage, type CoordinationMessage, type GroupResult, type MonitorState, type PlanState, type ServerMessage, type ServerPayload } from "@shepherd/shared";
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
import { FleetCoordination } from "./coordination";
import { CoordinatedApprovals } from "./coordination-approvals";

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
const mode = process.env.SHEPHERD_MODE ?? "single";
if (!["single", "multi-demo"].includes(mode)) throw new Error("SHEPHERD_MODE must be single or multi-demo");
const multi = mode === "multi-demo";
const consentMs = Math.max(1000, Math.min(600000, Number(process.env.SHEPHERD_LOAN_APPROVAL_MS) || 120000));
const newCoordination = () => new FleetCoordination(() => sim.observedFrame(), Date.now, consentMs);
let coordination = multi ? newCoordination() : undefined;
let approvals = new CoordinatedApprovals();
const actors = new Map<WebSocket, string>();
const queuedGrants = new Map<string, { actor: string; revision: number; task: string; missionRevision: number }>();
function configureQueueGuard() {
  if (!coordination) return;
  sim.queueGuard = (vehicle, task) => {
    const grant = queuedGrants.get(vehicle), c = coordination!.control(vehicle);
    return !!grant && grant.task === task && grant.actor === c.controller && grant.revision === c.revision
      && coordination!.mission(task).operator === c.controller && grant.missionRevision === coordination!.mission(task).revision
      && !coordination!.state().loans.some((l) => l.status === "active" && l.vehicle === vehicle);
  };
}
configureQueueGuard();
let host = new PlannerHost();
let monitor = new Monitor();
let replanPolicy = new ObservedReplanPolicy();
let session = randomUUID();
let seq = 0, mutation = 0;
let busy = false;
let plannerStatus: MonitorState["planner"] = { state: "idle" };
let plan: PlanState = { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: sim.nextScriptT() };
let triggers = new Set<string>();
let decisions: { message: DecisionMessage; actor?: string; revision?: number; grants?: { vehicle: string; task?: string; stamp: string }[] }[] = [];
const loanRequests = new Map<string, { actor: string; message: Extract<CoordinationMessage, { type: "request-loan" }>; socket: WebSocket }>();
const executingLoans = new Set<string>();
const groupRequests = new Map<string, { signature: string; result?: GroupResult }>();
let receipt: PlannerRequest["receipt"];
let lastPlanCheck = 0, lastRefresh = 0, sentEvents = 0;
let seeking = false, sentMonitor = "";
let lastSummary = 0, lastCot = 0;
let graphics = buildGraphics(scenario, roads, `${dataDir}graphics/frontier.json`);
const clients = new Set<WebSocket>();
const lastPong = new WeakMap<WebSocket, number>();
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
  ws.send(JSON.stringify(envelope(payload.type === "init" ? { ...payload, identity: { mode: multi ? "multi-demo" : "single", principal: actors.get(ws) ?? null } } : payload)));
}
function broadcast(payload: ServerPayload) {
  if (payload.type === "init") { for (const ws of clients) send(ws, payload); return; }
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
    ws.send(data);
  }
}
function currentPlan(): PlanState {
  const frame = sim.observedFrame();
  return { ...(coordination ? approvals.view(plan) : plan), ...(coordination ? { coordination: coordination.state() } : {}), groupOrders: afterAction.groupCounts(session), tasks: frame.tasks, zones: frame.zones, environment: frame.environment, nextScriptT: sim.nextScriptT() };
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
  const queued = acknowledgment ? undefined : decisions.shift();
  const decision = queued?.message, actor = queued?.actor;
  if (coordination && decision && !["loan-review", "loan-execute"].includes(decision.type) && (queued?.revision !== coordination.revision
    || queued?.grants?.some((g) => coordination!.decisionStamp(g.vehicle, g.task) !== g.stamp))) {
    coordination.audit(actor ?? "server", "decision-stale", "Coordination changed before decision processing");
    triggers.add("decision authorization changed"); return;
  }
  busy = true;
  plannerStatus = { ...plannerStatus, state: "busy", detail: undefined };
  lastRefresh = performance.now();
  void requestHost.request({ frame: sim.observedFrame(), triggers: causes, decision, receipt: acknowledgment, actor, coordination: coordination?.state() }).then((reply) => {
    if (session !== generation) return;
    if (coordination && (decision?.type === "loan-review" || decision?.type === "loan-execute")) {
      if (decision.type === "loan-review") {
        const key = `${actor}:${decision.requestId}`, pending = loanRequests.get(key);
        if (pending) {
          loanRequests.delete(key);
          try {
            if (mutation !== epoch || !reply.loanAssessment) throw new Error("Situation changed during loan review; request again");
            coordination.once(pending.actor, pending.message.requestId, pending.message, () => coordination!.request(pending.actor, pending.message, reply.loanAssessment!));
            mutation++; triggers.add("loan requested");
          } catch (e) { coordination.audit(actor!, "loan-request-rejected", (e as Error).message, decision.vehicle, decision.task); send(pending.socket, { type: "error", message: (e as Error).message }); }
        }
      } else {
        const loan = coordination.loan(decision.loanId!); executingLoans.delete(loan.id);
        try {
          if (mutation !== epoch || !reply.loanAssessment || !reply.intents.length || reply.intents.some((i) => i.vehicle !== loan.vehicle)) throw new Error("Situation changed during final loan preflight");
          coordination.canActivate(loan, reply.loanAssessment);
          const accepted = executeBatch(sim, reply.intents);
          if (!accepted.ok) throw new Error(accepted.detail);
          coordination.activate(loan, reply.loanAssessment); monitor.manage(loan.vehicle, sim.t); mutation++; triggers.add("loan control transferred");
        } catch (e) { coordination.invalidate(loan, (e as Error).message); }
      }
      broadcast({ type: "plan", plan: currentPlan() }); broadcast({ type: "routes", routes: sim.routes() });
      return;
    }
    if (mutation !== epoch && !reply.intents.length && !reply.groupResult) { triggers.add("state changed during calculation"); return; }
    plan = reply.plan;
    for (const event of reply.events) if (event.vehicle === "SHEPHERD" || event.vehicle === "OPERATOR") sim.emit(event.vehicle, event.severity, event.code, event.text);
    if (reply.intents.length) {
      let permissionError: string | undefined;
      if (coordination) try { coordination.authorize(actor ?? "", reply.intents); } catch (e) { permissionError = (e as Error).message; }
      if (reply.groupResult) {
        for (const item of reply.groupResult.results) {
          const intent = reply.intents.find((i) => i.vehicle === item.vehicle);
          if (!intent || item.state === "rejected") continue;
          const accepted = permissionError ? { ok: false, detail: permissionError } : mutation !== epoch ? { ok: false, detail: "Situation changed; review and send again" } : executeBatch(sim, [intent]);
          if (!accepted.ok) { item.state = "rejected"; item.detail = accepted.detail ?? "Order rejected"; }
          else monitor.manage(item.vehicle, sim.t);
        }
      } else receipt = permissionError ? { ok: false, detail: permissionError } : mutation !== epoch
        ? { ok: false, detail: "World changed during decision review; request a fresh proposal" }
        : executeBatch(sim, reply.intents);
      if (receipt && !receipt.ok) { sim.emit("SHEPHERD", "warn", "decision", receipt.detail ?? "Command rejected"); triggers.add("command dispatch failed"); }
      else if (!reply.groupResult) for (const intent of reply.intents) monitor.manage(intent.vehicle, sim.t);
      mutation++;
      if (coordination) {
        const accepted = !permissionError && (receipt?.ok || !!reply.groupResult);
        if (accepted) for (const intent of reply.intents) if (intent.kind === "queue") queuedGrants.set(intent.vehicle, { actor: actor!, revision: coordination.control(intent.vehicle).revision, task: intent.task, missionRevision: coordination.mission(intent.task).revision });
        for (const intent of reply.intents) {
          const groupItem = reply.groupResult?.results.find((r) => r.vehicle === intent.vehicle);
          const ok = accepted && (!groupItem || groupItem.state === "confirmed");
          coordination.audit(actor ?? "server", ok ? "command-dispatched" : "command-rejected", `${intent.kind}: ${permissionError ?? groupItem?.detail ?? receipt?.detail ?? "Simulator receipt"}`, intent.vehicle, "task" in intent ? intent.task : undefined);
        }
      }
    }
    if (reply.groupResult) {
      for (const item of reply.groupResult.results) sim.emit("OPERATOR", item.state === "rejected" ? "warn" : "info", "decision",
        `${item.vehicle}: ${reply.groupResult.action}${item.task ? ` ${item.task}` : ""} — ${item.detail}`, "operator");
      reply.groupResult.unassignedTasks = [...new Set([...reply.groupResult.unassignedTasks, ...reply.groupResult.results.filter((r) => r.state === "rejected" && r.task).map((r) => r.task!)])];
      broadcast({ type: "group-result", result: reply.groupResult });
      const cached = groupRequests.get(`${actor ?? "single"}:${reply.groupResult.requestId}`);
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
    if (decision?.type === "loan-review") {
      const key = `${actor}:${decision.requestId}`, pending = loanRequests.get(key); loanRequests.delete(key);
      if (pending) send(pending.socket, { type: "error", message: error.message });
    }
    if (decision?.type === "loan-execute") { executingLoans.delete(decision.loanId!); coordination?.invalidate(coordination.loan(decision.loanId!), "Planner failed before loan dispatch"); }
    for (const pending of loanRequests.values()) send(pending.socket, { type: "error", message: "Planner failed before reviewing the loan; retry after recovery" });
    loanRequests.clear(); executingLoans.clear();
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
  if (coordination) {
    const before = coordination.revision; coordination.update();
    if (coordination.revision !== before) { mutation++; triggers.add("loan lifecycle changed"); }
    if (!seeking && plannerStatus.state !== "error" && decisions.length < 16) {
      decisions.push(...approvals.ready(plan, coordination).map((item) => ({ ...item, revision: coordination!.revision })));
      for (const loan of coordination.state().loans.filter((l) => l.status === "approved" && !executingLoans.has(l.id))) {
        if (!coordination.online(loan.owner) || !coordination.online(loan.borrower) || decisions.length >= 16) continue;
        executingLoans.add(loan.id); decisions.push({ actor: loan.borrower, message: { type: "loan-execute", vehicle: loan.vehicle, task: loan.task, purpose: loan.purpose, borrower: loan.borrower, requestId: loan.id, loanId: loan.id } });
      }
    }
  }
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
    lastPong.set(socket, Date.now()); socket.on("pong", () => lastPong.set(socket, Date.now()));
    const params = new URL(req.url, "http://local").searchParams;
    const principal = params.get("demo") ?? (params.get("role") === "instructor" ? "instructor" : "");
    if (multi && DEMO_PRINCIPALS.some((p) => p.id === principal)) { actors.set(socket, principal); coordination!.connected(principal, 1); }
    if (multi ? principal === "instructor" : params.get("role") === "instructor") instructors.add(socket);
    send(socket, initMessage());
    if (instructors.has(socket)) sendTruth();
    socket.on("message", async (raw) => {
      let parsed: ReturnType<typeof ClientSchema.safeParse>;
      try { parsed = ClientSchema.safeParse(JSON.parse(String(raw))); } catch { send(socket, { type: "error", message: "Invalid JSON" }); return; }
      if (!parsed.success) { send(socket, { type: "error", message: "Invalid command" }); return; }
      if (parsed.data.session !== session) { send(socket, { type: "error", message: "Session changed. Review the current state." }); return; }
      const msg = parsed.data as ClientMessage;
      try {
        const actor = actors.get(socket);
        if (coordination) {
          if (!actor) throw new Error("Select an identity for this multi-operator demo");
          if (["setSpeed", "reset", "seek", "fire-script", "inject"].includes(msg.type) && actor !== "instructor") throw new Error("Only exercise control can change the simulation");
          if (["assign-control", "assign-mission", "request-loan", "decide-loan"].includes(msg.type)) {
            const command = msg as CoordinationMessage;
            if (command.type === "request-loan") {
              if (!coordination.replay(actor, command.requestId, command)) {
                coordination.eligible(actor, command.vehicle, command.task);
                if (decisions.length >= 16 || seeking || plannerStatus.state === "error") throw new Error("Planner unavailable; try again after recovery");
                const key = `${actor}:${command.requestId}`, pending = loanRequests.get(key);
                if (pending && JSON.stringify(pending.message) !== JSON.stringify(command)) throw new Error("Request identifier reused");
                if (!pending) {
                  loanRequests.set(key, { actor, message: command, socket });
                  decisions.push({ actor, message: { type: "loan-review", vehicle: command.vehicle, task: command.task, purpose: command.purpose, borrower: actor, requestId: command.requestId } });
                }
              }
            } else {
              coordination.once(actor, command.requestId, command, () => {
                if (command.type === "decide-loan") coordination!.decide(actor, command); else coordination!.assign(actor, command);
              });
              mutation++; triggers.add("coordination changed");
            }
            afterStep(); broadcast({ type: "plan", plan: currentPlan() }); return;
          }
          if (msg.type === "set-authority") throw new Error("Multi-operator mode uses ASK ALL");
          if (msg.type === "decide" || msg.type === "decide-issue" || msg.type === "approve-all") {
            approvals.stage(actor, msg, plan, coordination); afterStep(); return;
          }
          if (msg.type === "group-command") coordination.authorize(actor, msg.vehicles.map((vehicle) => ({ kind: "rtb", vehicle, reason: "Permission check" })));
          if (msg.type === "group-command" && msg.tasks?.some((id) => coordination!.mission(id).operator !== actor)) throw new Error("A selected mission belongs to another operator");
          if (msg.type === "remove-constraint" && actor !== "supervisor") throw new Error("The supervisor manages shared route restrictions");
          if (msg.type === "retry-planner" && actor !== "supervisor") throw new Error("The supervisor restarts the planner");
          if (msg.type === "acknowledge-anomaly") {
            const anomaly = monitor.state().find((a) => a.id === msg.id);
            if (anomaly && actor !== "supervisor" && coordination.control(anomaly.vehicle).controller !== actor) throw new Error("Alert belongs to another controller");
          }
        } else if (["assign-control", "assign-mission", "request-loan", "decide-loan"].includes(msg.type)) throw new Error("Start the server with SHEPHERD_MODE=multi-demo to coordinate operators");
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
          coordination = multi ? newCoordination() : undefined;
          for (const id of actors.values()) coordination?.connected(id, 1);
          approvals = new CoordinatedApprovals(); queuedGrants.clear(); loanRequests.clear(); executingLoans.clear(); configureQueueGuard();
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
            const loanEnd = coordination?.state().loans.filter((l) => l.status === "active" && l.untilT! > sim.t).map((l) => l.untilT!) ?? [];
            sim.seek(Math.min(msg.t, sim.t + 30, ...loanEnd));
            if (coordination) { const before = coordination.revision; coordination.update(); if (coordination.revision !== before) mutation++; }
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
            const signature = JSON.stringify({ actor, ...msg }), cached = groupRequests.get(`${actor ?? "single"}:${msg.requestId}`);
            if (cached) {
              if (cached.signature !== signature) send(socket, { type: "error", message: "Order identifier already used for different commands" });
              else if (cached.result) send(socket, { type: "group-result", result: cached.result });
              else send(socket, { type: "error", message: "These orders are already being processed" });
              return;
            }
            groupRequests.set(`${actor ?? "single"}:${msg.requestId}`, { signature });
            if (groupRequests.size > 500) groupRequests.delete(groupRequests.keys().next().value!);
          }
          decisions.push({ message: msg as DecisionMessage, actor, revision: coordination?.revision,
            grants: coordination && msg.type === "group-command" ? msg.vehicles.map((vehicle) => ({ vehicle, stamp: coordination!.decisionStamp(vehicle) })) : undefined });
        }
        afterStep();
      } catch (error) {
        coordination?.audit(actors.get(socket) ?? "unselected", "command-rejected", error instanceof Error ? error.message : "Command failed");
        send(socket, { type: "error", message: error instanceof Error ? error.message : "Command failed" });
      }
    });
    socket.on("close", () => {
      const actor = actors.get(socket);
      if (actor && coordination) {
        coordination.connected(actor, -1);
        if (!coordination.online(actor)) {
          approvals.disconnect(actor); decisions = decisions.filter((d) => d.actor !== actor); executingLoans.clear(); mutation++;
          for (const [key, pending] of loanRequests) if (pending.actor === actor) loanRequests.delete(key);
          coordination.audit(actor, "disconnect", "Unsent decisions withdrawn. Last accepted commands continue; active control is unchanged");
          triggers.add("operator disconnected");
        }
      }
      actors.delete(socket); clients.delete(socket); instructors.delete(socket);
    });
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
const heartbeat = setInterval(() => { if (multi) for (const ws of clients) {
  if (Date.now() - (lastPong.get(ws) ?? 0) > 10000) ws.terminate(); else if (ws.readyState === ws.OPEN) ws.ping();
} }, 5000);
app.addHook("onClose", async () => { clearInterval(timer); clearInterval(heartbeat); host.close(); cot?.close(); scenarioBuilder.close(); await saveReview(); await reviewStore.flush(); });
const address = await app.listen({ port: PORT, host: multi ? "127.0.0.1" : "0.0.0.0" });
afterAction.capture(reviewInput());
console.log(`SHEPHERD game on ${address} (ws: /ws)`);
if (multi) console.log("MULTI-DEMO: selectable identities are not authentication; server is loopback-only. Open ?demo=operator-a, ?demo=operator-b and ?demo=supervisor.");
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void app.close().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); }); });
