// Test harness: the real scenario, simulation and planner, driven second by second
// exactly like the server's seek loop, with a scriptable "operator".
//
// EVALUATION (for comparing planning strategies on identical information):
//
//   import { runScenario } from "./harness";
//   const m = runScenario("eval-swarm-failure", { strategy: "greedy" });
//   // m = { scenario, set, strategy, authority, deliveriesDone, deliveriesTotal, deadlinesMet, deadlinesMissed,
//   //       primaryMet, primaryMissed, valueDelivered, energyUsed, reassignments, strandedVehicles,
//   //       plans, computeMs }
//
// Scenarios live in data/scenarios/eval/*.json (format: data/scenarios/eval/README.md); `listScenarios()` lists
// them with their set ("tuning" or "evaluation"). Strategies: "optimal" (branch and bound on the ranked
// objective), "greedy", "priority-rule". The operator approves every plan immediately unless `operator` is given.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { haversineM, weatherAt, ScenarioSchema, ObjectiveSchema, DEFAULT_OBJECTIVE, type Authority, type Change, type Injection, type LonLat, type Proposal, type Scenario } from "@shepherd/shared";
import { Roads } from "../src/roads";
import { Dem } from "../src/dem";
import { Simulation } from "../src/sim";
import { Planner } from "../src/planner";

const dataDir = fileURLToPath(new URL("../../../data/", import.meta.url));
const roads = new Roads(`${dataDir}roads.json`);
const dem = new Dem(`${dataDir}dem`);
const waterways = new Map<string, [number, number][]>(
  readdirSync(`${dataDir}water`).filter((f) => f.endsWith(".json"))
    .map((f) => { const w = JSON.parse(readFileSync(`${dataDir}water/${f}`, "utf8")); return [w.name, w.path]; }),
);
const scenario = ScenarioSchema.parse(JSON.parse(readFileSync(`${dataDir}scenarios/lt-brigade45-0310.json`, "utf8")));

/** A fresh copy of the base scenario (e.g. to drop its scripted events for an isolated test). */
export const baseScenario = (): Scenario => structuredClone(scenario);

/** Scenario clock "HH:MM" (local) → sim seconds. Scenario starts 02:50. */
export const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h * 60 + m - (2 * 60 + 50)) * 60;
};

export type Operator = (p: Proposal, h: World) => void;

export class World {
  sim: Simulation;
  planner: Planner;
  constructor(sc: Scenario = scenario) {
    this.sim = new Simulation(sc, roads, dem, waterways);
    this.planner = new Planner(this.sim);
  }
  private lastCheck = 0;
  /** called after every planner run that may have produced something new */
  operator?: Operator;
  checks: ((w: World) => void)[] = [invariants];
  /** last true position of each vehicle, for the no-teleport check */
  lastPos = new Map<string, { pos: LonLat; t: number }>();

  /** Advance to sim time t, one second at a time, running the planner like the server does. */
  until(t: number) {
    while (this.sim.t < t) {
      this.sim.seek(Math.min(t, this.sim.t + 1));
      if (this.sim.triggers.length) { const tr = this.sim.triggers; this.sim.triggers = []; this.planner.run(tr); this.lastCheck = this.sim.t; }
      else if (this.sim.t - this.lastCheck >= 20) { this.planner.run(["periodic check"]); this.lastCheck = this.sim.t; }
      this.planner.autoApprove(); // like the worker: delegated authority acts before the operator
      if (this.operator) for (const p of this.pendingProposals()) this.operator(p, this);
      for (const c of this.checks) c(this);
    }
  }
  for(s: number) { this.until(this.sim.t + s); }

  v(id: string) { return this.sim.vehicle(id)!; }
  pendingProposals() { return this.planner.proposals.filter((p) => p.changes.some((c) => c.status === "pending")); }
  pending(): Change[] { return this.planner.proposals.flatMap((p) => p.changes.filter((c) => c.status === "pending")); }
  approveAll() { for (const p of this.pendingProposals()) this.planner.approveAll(p.id); }
}

/** Things that must hold at every second of every run. */
export function invariants(w: World) {
  const { sim, planner } = w;
  for (const v of sim.vehicles) {
    const s = v.state, id = v.spec.id;
    assert.ok(Number.isFinite(s.energy) && s.energy >= 0 && s.energy <= 1, `${id} energy ${s.energy} at t=${sim.t}`);
    assert.ok(Number.isFinite(s.pos[0]) && Number.isFinite(s.pos[1]), `${id} position NaN at t=${sim.t}`);
    if (v.depleted) {
      assert.equal(s.spd, 0, `${id} is off but moving at t=${sim.t}`);
      assert.equal(v.report.contact, false, `${id} is off but reported in contact at t=${sim.t}`);
      assert.equal(s.taskId, null, `${id} is off but still holds task ${s.taskId} at t=${sim.t}`);
    }
  }
  // No teleporting: nothing moves faster than it can (km/h, with margin).
  // top speed over ground: the vehicle's cruise speed, plus the wind (aircraft) or the river current (boats), plus margin
  const maxKmh = (v: (typeof sim.vehicles)[number]) => {
    const extra = v.spec.type.startsWith("uav") ? weatherAt(sim.environment, v.state.pos).windKmh
      : v.spec.type === "usv.surface" ? Math.max(0, ...sim.environment.rivers.map((r) => r.currentKmh)) : 0;
    return v.profile.cruiseKmh * 1.2 + extra + 5;
  };
  for (const v of sim.vehicles) {
    const prev = w.lastPos.get(v.spec.id);
    if (prev && sim.t > prev.t) {
      const d = haversineM(prev.pos, v.state.pos), lim = (maxKmh(v) / 3.6) * (sim.t - prev.t) + 5;
      assert.ok(d <= lim, `${v.spec.id} jumped ${Math.round(d)} m in ${(sim.t - prev.t).toFixed(1)} s (mode ${v.mode.kind}) at t=${sim.t}`);
    }
    w.lastPos.set(v.spec.id, { pos: v.state.pos, t: sim.t });
  }
  for (const t of sim.tasks.values()) {
    if (t.status === "assigned" && t.assignee) {
      const v = sim.vehicle(t.assignee)!;
      assert.ok(!v.depleted, `${t.id} assigned to ${t.assignee}, which is off, at t=${sim.t}`);
    }
  }
  // Undecided steps never involve a vehicle that is off, flat or waiting for a crew,
  // except the step that calls the recovery crew.
  for (const c of w.pending()) {
    if (c.kind === "recovery") continue;
    const v = sim.vehicle(c.vehicle)!;
    assert.ok(!v.depleted && !v.destroyed && v.recoveryAt === undefined, `pending ${c.kind} "${c.title}" involves ${c.vehicle} which is off/awaiting recovery at t=${sim.t}`);
    assert.ok(v.report.energy >= 0.05, `pending ${c.kind} "${c.title}" involves ${c.vehicle} at ${Math.round(v.report.energy * 100)}% at t=${sim.t}`);
  }
  for (const p of planner.proposals) for (const i of p.issues) assert.ok(i.key, `issue without key in ${p.label}`);
}

/** Deterministic PRNG (mulberry32) for fuzzing. */
export function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ==================================================================== evaluation
export interface EvalScenario {
  name: string;
  set: "tuning" | "evaluation";
  description?: string;
  base: string;
  keepScript?: boolean;
  until: string;
  objective?: unknown;
  events: { at: string; injection: Injection }[];
}

export interface EvalMetrics {
  scenario: string; set: string; strategy: string; authority: Authority;
  deliveriesDone: number; deliveriesTotal: number;
  deadlinesMet: number; deadlinesMissed: number;
  primaryMet: number; primaryMissed: number;
  /** sum of the objective's task value over delivered tasks */
  valueDelivered: number;
  /** battery used by the whole fleet, in full batteries */
  energyUsed: number;
  /** times a task moved to another vehicle after it was assigned */
  reassignments: number;
  /** vehicles that ran flat or were destroyed */
  strandedVehicles: number;
  plans: number;
  /** total planner compute time, ms */
  computeMs: number;
}

/** The evaluation scenarios on disk, with their set. */
export function listScenarios(): { file: string; name: string; set: string }[] {
  return readdirSync(`${dataDir}scenarios/eval`).filter((f) => f.endsWith(".json")).map((f) => {
    const e = JSON.parse(readFileSync(`${dataDir}scenarios/eval/${f}`, "utf8")) as EvalScenario;
    return { file: f.replace(/\.json$/, ""), name: e.name, set: e.set };
  });
}

/**
 * Play an evaluation scenario to the end and measure the outcome. Same seedless, deterministic simulation for
 * every strategy, so differences come from the planner only.
 */
export function runScenario(file: string, opts: { strategy?: "optimal" | "greedy" | "priority-rule"; authority?: Authority; operator?: Operator; checks?: boolean } = {}): EvalMetrics {
  const e = JSON.parse(readFileSync(`${dataDir}scenarios/eval/${file}.json`, "utf8")) as EvalScenario;
  const base = ScenarioSchema.parse(JSON.parse(readFileSync(`${dataDir}scenarios/${e.base}.json`, "utf8")));
  const sc: Scenario = { ...base, script: e.keepScript === false ? [] : base.script, objective: e.objective ? ObjectiveSchema.parse(e.objective) : base.objective };
  const w = new World(sc);
  if (opts.checks === false) w.checks = [];
  w.planner.strategy = opts.strategy ?? "optimal";
  if (opts.authority) w.planner.setAuthority(opts.authority);
  w.operator = opts.operator ?? ((p, h) => h.planner.approveAll(p.id));
  // fleet energy use: sum of every decrease (recharges and swaps don't count)
  let energyUsed = 0;
  const lastE = new Map<string, number>();
  w.checks.push((x) => { for (const v of x.sim.vehicles) { const p = lastE.get(v.spec.id); if (p !== undefined && v.state.energy < p) energyUsed += p - v.state.energy; lastE.set(v.spec.id, v.state.energy); } });
  for (const ev of [...e.events].sort((a, b) => at(a.at) - at(b.at))) {
    w.until(at(ev.at));
    w.sim.inject(ev.injection);
  }
  w.until(at(e.until));
  const obj = sc.objective ?? DEFAULT_OBJECTIVE;
  const deliveries = [...w.sim.tasks.values()].filter((t) => t.type === "deliver");
  const onTime = (t: (typeof deliveries)[number]) => t.status === "done" && (t.deadline === undefined || (t.doneT ?? Infinity) <= t.deadline);
  const withDeadline = deliveries.filter((t) => t.deadline !== undefined);
  const primary = deliveries.filter((t) => t.priority <= obj.primaryMaxPriority);
  // reassignments: approved delivery steps for a task beyond its first one
  const assigns = new Map<string, number>();
  for (const p of w.planner.proposals) for (const c of p.changes) if (c.status === "approved" && c.kind === "assign" && c.task) assigns.set(c.task, (assigns.get(c.task) ?? 0) + 1);
  const initialCarrier = new Set(deliveries.filter((t) => t.createdT === 0).map((t) => t.id));
  const reassignments = [...assigns].reduce((n, [task, k]) => n + Math.max(0, k - (initialCarrier.has(task) ? 0 : 1)), 0);
  return {
    scenario: file, set: e.set, strategy: w.planner.strategy, authority: w.planner.authority,
    deliveriesDone: deliveries.filter((t) => t.status === "done").length, deliveriesTotal: deliveries.length,
    deadlinesMet: withDeadline.filter(onTime).length, deadlinesMissed: withDeadline.filter((t) => !onTime(t)).length,
    primaryMet: primary.filter(onTime).length, primaryMissed: primary.filter((t) => !onTime(t)).length,
    valueDelivered: deliveries.filter((t) => t.status === "done").reduce((n, t) => n + (obj.taskValue[String(t.priority)] ?? 0), 0),
    energyUsed: Math.round(energyUsed * 1000) / 1000,
    reassignments,
    strandedVehicles: w.sim.vehicles.filter((v) => v.depleted).length,
    plans: w.planner.proposals.length,
    computeMs: Math.round(w.planner.proposals.reduce((n, p) => n + p.solveMs, 0) * 10) / 10,
  };
}
