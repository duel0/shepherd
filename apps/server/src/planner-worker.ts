import { parentPort } from "node:worker_threads";
import { createWorld } from "./world";
import { Planner } from "./planner";
import type { PlannerRequest, PlannerReply, Intent } from "./planner-protocol";
import { DEFAULT_OBJECTIVE } from "@shepherd/shared";

const { sim } = createWorld();
const planner = new Planner(sim);
const scenarioObjective = structuredClone(sim.scenario.objective ?? DEFAULT_OBJECTIVE);
let intents: Intent[] = [];
let awaiting: string[] = [];

const rtb = sim.cmdRtb.bind(sim), deliver = sim.cmdDeliver.bind(sim), relay = sim.cmdRelay.bind(sim), recon = sim.cmdRecon.bind(sim), recovery = sim.cmdRecovery.bind(sim);
sim.cmdRtb = (vehicle, reason, factor) => { intents.push({ kind: "rtb", vehicle, reason, factors: factor ? sim.roads.g.edges.map((_, i) => factor(i)) : undefined }); rtb(vehicle, reason, factor); };
sim.cmdDeliver = (vehicle, task, factor, continueOnLostLink) => {
  intents.push({ kind: "assign", vehicle, task, factors: sim.roads.g.edges.map((_, i) => factor?.(i) ?? 1), continueOnLostLink });
  deliver(vehicle, task, factor, continueOnLostLink);
};
sim.cmdRelay = (vehicle, at, radius, label) => { intents.push({ kind: "relay", vehicle, at, radius, label }); relay(vehicle, at, radius, label); };
sim.cmdRecon = (vehicle, path, label) => { intents.push({ kind: "recon", vehicle, path, label }); recon(vehicle, path, label); };
sim.cmdRecovery = (vehicle) => { intents.push({ kind: "recovery", vehicle }); recovery(vehicle); };
const search = sim.cmdSearch.bind(sim), queue = sim.cmdQueueDeliver.bind(sim);
sim.cmdSearch = (vehicle, task) => { intents.push({ kind: "search", vehicle, task }); search(vehicle, task); };
sim.cmdQueueDeliver = (vehicle, task, factor) => {
  intents.push({ kind: "queue", vehicle, task, factors: sim.roads.g.edges.map((_, i) => factor?.(i) ?? 1) });
  queue(vehicle, task, factor);
};

parentPort!.on("message", (request: PlannerRequest) => {
  sim.loadObservedFrame(request.frame);
  planner.strategy = request.evaluation?.strategy ?? "optimal";
  sim.scenario.objective = request.evaluation?.objective === "cost-only"
    ? { ...scenarioObjective, order: ["cost"] } : structuredClone(scenarioObjective);
  // Opt-in internal capability. Default stays exact until UI proof labels are verified.
  planner.setSearchBudget(request.searchBudget);
  sim.events.length = 0;
  intents = [];
  if (request.checkpoint) { planner.restore(request.checkpoint); planner.run(["worker recovered"]); }
  if (request.receipt) {
    if (request.receipt.groupResult) planner.confirmGroup(request.receipt.groupResult);
    for (const p of planner.proposals) for (const c of p.changes) if (awaiting.includes(c.id)) {
      c.execution = { state: request.receipt.ok ? "confirmed" : "failed", updatedT: sim.t, detail: request.receipt.detail };
      if (!request.receipt.ok) c.progress = { state: "failed", text: request.receipt.detail ?? "Command rejected" };
    }
    awaiting = [];
  }
  if (request.triggers.length) planner.run(request.triggers);
  const m = request.decision;
  if (m?.type === "decide") planner.decide(m.proposalId, m.changeId, m.action, m.override, m.alternative);
  if (m?.type === "decide-issue") planner.decideIssue(m.proposalId, m.issueId, m.action, m.override);
  if (m?.type === "approve-all") planner.approveAll(m.proposalId);
  if (m?.type === "remove-constraint") planner.removeConstraint(m.id);
  if (m?.type === "set-authority") planner.setAuthority(m.level);
  const groupResult = m?.type === "group-command" ? planner.commandGroup(m) : undefined;
  // commandGroup builds intents on the mirror. Restore received observations
  // before reporting progress, until authoritative per-vehicle receipts arrive.
  if (groupResult) sim.loadObservedFrame(request.frame);
  // Delegated authority: SHEPHERD approves what the operator allowed it to.
  if (!groupResult) planner.autoApprove();
  if (intents.length) {
    awaiting = planner.proposals.flatMap((p) => p.changes.filter((c) => c.execution?.state === "approved").map((c) => c.id));
    for (const p of planner.proposals) for (const c of p.changes) if (awaiting.includes(c.id)) c.execution = { state: "sent", updatedT: sim.t };
  }
  const reply: PlannerReply = { id: request.id, plan: planner.state(), events: sim.events, intents, checkpoint: planner.checkpoint(), groupResult };
  parentPort!.postMessage(reply);
});
