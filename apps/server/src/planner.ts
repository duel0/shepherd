// SHEPHERD planner. Turns changes in the situation into a proposed plan the operator can
// approve, modify or override.
//
//   1. Detect problems on the operator's picture (vehicle reports, never ground truth):
//      deliveries a vehicle can no longer finish, units out of radio contact, unassigned tasks.
//   2. Turn them into NEEDS (a delivery to staff, a relay to place) and, for every need,
//      the OPTIONS: each vehicle that could do it, with a cost (priority-weighted arrival time
//      and lateness, what it has to drop, energy risk). Routes come from A* on the road graph.
//   3. BRANCH AND BOUND over every combination of options (plus "leave unserved") finds the
//      plan with the lowest total cost when search finishes. Optional bounded search
//      reports its proof status explicitly. A greedy baseline is scored too.
//   4. Explain each problem in plain language: problem → why → solution, with the steps.
import {
  haversineM, isAir, PROFILE_DEFAULTS,
  type Alternative, type Authority, type Change, type Constraint, type CostPart, type Phase, type Issue, type LonLat, type PlanState, type Proposal,
  type SearchStats, type Story, type StoryStep, type Task, type VehicleState,
  energyForMetres, loadSpeedFactor, type VehicleProfile,
  roadEffect, weatherAt, airEffect, coldFactor, energyForMinutes, bearingDeg,
  carries, cannotCarry,
  DEFAULT_OBJECTIVE, type Objective,
} from "@shepherd/shared";
import { LINK_LOST, PACK_SWAP_S, RECOVERY_AIR_S, RECOVERY_GROUND_S, SCOUT_FRESH_S, SEARCH_DONE, lawnmower, segmentAt, type Simulation } from "./sim";
import { anytimeAssignment, type SearchBudget } from "./integration/anytime-assignment";
import type { ClientMessage, GroupResult } from "@shepherd/shared";
import type { CoordinationState, LoanAssessment } from "@shepherd/shared";
import { createHash } from "node:crypto";

const RESERVE = 0.03; // UGV energy kept back on arrival
const ROAD_FACTOR = 1.35; // straight line → road distance estimate
/** Relay reach to a ground radio inside jamming (same factor as the simulation's ground receivers). */
const JAM_GROUND = 0.22;
const LOST_DEBOUNCE_S = 20; // wait for simultaneous losses before planning a relay
const MIN_ON_STATION_MIN = 20;
/** branch and bound gives up after this many search nodes and hands over to the Hungarian algorithm */
const NODE_BUDGET = 150_000;
/** only this many nearest candidates per delivery (and relay) are fully routed and costed */
const CANDIDATES = 12;
/** vehicles that can't do a job, listed one by one on its card (with the reason); the rest are summarised */
const MAX_UNABLE_LISTED = 8;
/** link quality a route point needs to count as "in radio contact" (above the lost-link threshold, with margin) */
const COVER_Q = 0.15;

// ---------------------------------------------------------------- cost model (minutes-equivalent)
/** weight of each minute of travel, by priority */
const TIME_W: Record<number, number> = { 1: 3, 2: 2, 3: 1, 4: 0.5 };
/** weight of each minute late, by priority */
const LATE_W: Record<number, number> = { 1: 40, 2: 15, 3: 3, 4: 1 };
/** cost of leaving a task without a vehicle */
const UNSERVED: Record<number, number> = { 1: 20000, 2: 5000, 3: 1500, 4: 500 };
const RELAY_UNSERVED_PER_UNIT = 3000;

const pct = (x: number) => `${Math.round(x * 100)}%`;
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
const mins = (s: number) => (s < 60 ? `${Math.max(0, Math.round(s))} s` : `${Math.round(s / 60)} min`);

type Draft = Omit<Change, "id" | "status">;

interface Option {
  vehicle: string;
  feasible: boolean;
  cost: number;
  value: string;
  note: string;
  run: () => void;
  /** re-checked before approval: null if still doable, otherwise why not */
  check?: () => string | null;
  draft?: Draft;
  edges?: number[];
  /** plain-language fragment for the solution sentence */
  phrase?: string;
  path?: LonLat[];
  scoutedFraction?: number;
  etaS?: number;
  breakdown?: CostPart[];
  /** for plain-language sentences */
  plain?: string;
  stayMin?: number;
  /** what this option takes the vehicle away from, if anything (a trade-off for the operator) */
  drops?: string;
  /** priority of the task it drops, for the ranked objective */
  dropsPriority?: number;
  /** deliveries: the same command with the pre-approved "keep driving when out of radio range" behaviour */
  runCarryOn?: () => void;
  /** ranked cost in the scenario's objective order (set by run) */
  vec?: number[];
  /** not fully evaluated because closer candidates exist: summarised as "+N more" on the card */
  hidden?: boolean;
}

/** A story whose steps still point at draft indices (turned into change ids at the end). */
type DraftStory = Omit<Story, "steps"> & { steps: (StoryStep & { d?: number })[] };

/** Cost parts at full precision: the optimiser compares exact sums; only the UI rounds. */
const parts = (xs: [string, number][]): CostPart[] => xs.filter(([, v]) => v > 0).map(([label, value]) => ({ label, value }));

type Need =
  | { kind: "deliver"; key: string; task: Task; freedFrom?: string; overridden?: boolean; blockedAhead?: { vehicle: string; where: string } }
  | { kind: "relay"; key: string; at: LonLat; covers: string[]; jammed: boolean }
  | { kind: "search"; key: string; task: Task };

interface Action { run: () => void; check: () => string | null; issue: string; alts: Map<string, () => void>; edges?: number[]; covers?: string[]; carryOn?: boolean }

/** Energy left after driving `m` metres (UGV). */
const afterDrive = (p: VehicleProfile, energy: number, m: number, kg = 0) => energy - energyForMetres(p, m, kg);
/** Speed factor of a ground vehicle vs the 20 km/h reference the road graph's times assume. */
const groundFactor = (p: VehicleProfile, kg = 0) => (p.cruiseKmh / 20) * loadSpeedFactor(p, kg);
/** Below this a vehicle is never planned for, only recovered. */
const FLAT = 0.05;
/** A UGV is sent home only if it arrives with at least this much. */
const HOME_MARGIN = 0.02;

export class Planner {
  proposals: Proposal[] = [];
  constraints: Constraint[] = [];
  version = 0;
  private actions = new Map<string, Action>();
  /** problems already put to the operator, with the state they were in at the time */
  private handled = new Map<string, string>();
  private avoidEdges = new Set<number>();
  private blockedEdges = new Set<number>();
  private constraintEdges = new Map<string, number[]>();
  private overriddenTasks = new Set<string>();
  private seq = 0;
  private letter = 0;
  private carry: string[] = [];
  private reported = new Set<string>();
  private constraintSeq = 0;
  /** how plans are produced: exact optimum (default), or a baseline for comparison */
  strategy: "optimal" | "greedy" | "priority-rule" = "optimal";
  /** delegated authority: what SHEPHERD may approve on its own */
  authority: Authority = "ask-all";
  /** proposals created before this sim time stay with the operator after a level change */
  private authoritySince = 0;
  private constraintRevision = 0;
  private proposalConstraintRevision = -1;

  constructor(private sim: Simulation, private searchBudget?: SearchBudget) {}
  setSearchBudget(budget?: SearchBudget) { this.searchBudget = budget; }

  assessLoan(vehicle: string, taskId: string, purpose: "mission" | "relay", borrower: string, coordination: CoordinationState, execute = false): LoanAssessment {
    this.routeCache.clear(); this.scoutedFactor = undefined;
    const task = this.sim.tasks.get(taskId), v = this.sim.vehicle(vehicle);
    const current = v?.report.taskId ? this.sim.tasks.get(v.report.taskId) : undefined;
    const owner = coordination.controls.find((c) => c.vehicle === vehicle)?.owner ?? "supervisor";
    const lenderWork = [...this.sim.tasks.values()].filter((t) => t.id !== taskId && !["done", "failed"].includes(t.status)
      && coordination.missions.some((m) => m.task === t.id && m.operator === owner));
    const fingerprint = createHash("sha256").update(JSON.stringify({ vehicle, task: task && [task.id, task.priority, task.status, task.assignee],
      current: current && [current.id, current.priority, current.status], epoch: v?.epoch, queued: v?.queued,
      lenderWork: lenderWork.map((t) => [t.id, t.priority, t.status, t.assignee]), constraints: this.constraints, purpose })).digest("hex");
    const no = (reason: string): LoanAssessment => ({ feasible: false, significant: false, reason, fingerprint, impact: "Not eligible" });
    if (!task || !v || ![1, 2].includes(task.priority) || ["done", "failed"].includes(task.status)) return no("An open P1/P2 mission is required");
    if (current && current.id !== task.id && (current.priority <= task.priority || current.type === "relay")) return no("Equal/higher-priority work and active relay coverage are protected");
    if (v.queued) return no("A queued mission must be released before lending");
    const covers = task.assignee ? [task.assignee] : [];
    const supported = task.assignee ? this.sim.vehicle(task.assignee)?.report : undefined;
    const get = (id: string) => purpose === "relay"
      ? (supported ? this.relayOptions(supported.pos, covers, new Set()).find((o) => o.vehicle === id) : undefined)
      : task.type === "deliver" ? this.deliveryOptions(task, new Set(), new Set([id])).find((o) => o.vehicle === id)
      : task.type === "search" ? this.searchOptions(task, new Set()).find((o) => o.vehicle === id) : undefined;
    const option = get(vehicle);
    if (!option?.feasible || !v.report.contact) return no(option?.note ?? "No compatible mission capability or supported relay target");
    if (option.draft?.kind === "assign" && option.draft.timeline?.some((p) => p.kind === "wait")) return no("This vehicle is available only after its current mission");
    // Do not rescue the borrower's urgent outcome by making a lender's equal/higher priority job unserved.
    const lenderIds = coordination.controls.filter((c) => c.controller === owner).map((c) => c.vehicle);
    for (const work of lenderWork.filter((t) => t.status === "pending" && t.priority <= task.priority)) {
      const capable = (id: string) => {
        const other = this.sim.vehicle(id); if (!other || other.report.taskId || !other.report.contact) return false;
        const o = work.type === "deliver" ? this.deliveryOptions(work, new Set(), new Set([id])).find((o) => o.vehicle === id)
          : work.type === "search" ? this.searchOptions(work, new Set()).find((o) => o.vehicle === id) : undefined;
        return !!o?.feasible && (work.deadline === undefined || (o.etaS !== undefined && this.sim.t + o.etaS <= work.deadline));
      };
      if (!lenderIds.filter((id) => id !== vehicle).some(capable) && (current?.priority ?? 4) > work.priority) {
        const o = work.type === "deliver" ? this.deliveryOptions(work, new Set(), new Set([vehicle])).find((o) => o.vehicle === vehicle)
          : work.type === "search" ? this.searchOptions(work, new Set()).find((o) => o.vehicle === vehicle) : undefined;
        if (o?.feasible && (work.deadline === undefined || (o.etaS !== undefined && this.sim.t + o.etaS <= work.deadline)))
          return no(`Lender's P${work.priority} mission ${work.id} would lose its only evaluated compatible/on-time resource`);
      }
    }
    const ownIds = coordination.controls.filter((c) => c.controller === borrower && c.vehicle !== vehicle
      && !coordination.loans.some((l) => l.status === "active" && l.vehicle === c.vehicle)).map((c) => c.vehicle);
    const alreadySearching = task.type === "search" && task.assignee && ownIds.includes(task.assignee) ? this.sim.vehicle(task.assignee)?.report : undefined;
    if (purpose === "mission" && alreadySearching?.contact && alreadySearching.taskId === task.id && !alreadySearching.faults.length)
      return no("Owned aircraft is already searching; no verified urgent-outcome improvement established");
    const own = ownIds.map(get).filter((o): o is Option => !!o?.feasible && Number.isFinite(o.etaS)).sort((a, b) => a.etaS! - b.etaS!)[0];
    const etaS = option.etaS, ownEtaS = own?.etaS;
    const significant = purpose === "relay" ? !!supported && !supported.contact
      : !own || (task.deadline !== undefined && etaS !== undefined && this.sim.t + etaS <= task.deadline && this.sim.t + ownEtaS! > task.deadline);
    const assessment: LoanAssessment = { feasible: true, significant, etaS, ownEtaS, fingerprint,
      reason: significant ? purpose === "relay" ? "Restore contact supporting this urgent mission" : !own ? "No compatible owned solution found among evaluated options" : "Avoids an urgent deadline miss"
        : "Owned vehicles can serve the mission; no urgent outcome improvement found",
      interruptedTask: current?.id, interruptedPriority: current?.priority,
      impact: current ? `Pauses P${current.priority}: ${current.label}. Its work requires replanning; resumption and deadlines are not guaranteed. ${option.note}`
        : `Lender loses one available reserve for the loan. ${option.note}` };
    if (lenderWork.length) assessment.impact += ` Lender has ${lenderWork.length} other open mission(s); no global feasibility guarantee.`;
    if (execute && significant) option.run();
    return assessment;
  }

  setAuthority(level: Authority) {
    if (level === this.authority) return;
    this.authority = level;
    this.authoritySince = this.sim.t;
    const label = { "ask-all": "ASK ALL: every action needs your approval", routine: "ROUTINE AUTO: SHEPHERD acts when nothing is given up, asks on trade-offs", auto: "AUTO + REPORT: SHEPHERD acts and reports" }[level];
    this.sim.emit("OPERATOR", "info", "decision", `Authority set to ${label}`);
    this.version++;
  }

  /** Approve, on the operator's behalf, every waiting solution the current authority level covers. */
  autoApprove() {
    if (this.authority === "ask-all") return;
    for (const p of [...this.proposals]) for (const issue of p.issues) {
      if (p.createdT < this.authoritySince) continue; // already waiting when the level changed: still the operator's call
      const steps = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)).filter((c) => c?.status === "pending");
      if (!steps.length) continue;
      if (this.authority === "routine" && (issue.needsYou?.length ?? 0) > 0) continue;
      issue.autoBy = this.authority;
      this.decideIssue(p.id, issue.id, "approve", undefined, "shepherd");
    }
  }

  /** Explicit operator orders, evaluated on the worker's received picture using existing routing and constraints. */
  commandGroup(command: Extract<ClientMessage, { type: "group-command" }>): GroupResult {
    this.routeCache.clear();
    const result: GroupResult = { requestId: command.requestId, action: command.action, results: [], unassignedTasks: [] };
    const selected = new Set(command.vehicles);
    const used = new Set<string>();
    if (command.action === "rtb") {
      for (const id of selected) {
        const v = this.sim.vehicle(id);
        let why = this.unusable(id);
        if (!why && v) {
          if (v.report.faults.includes("motor")) why = "drive failure";
          else if (v.spec.type === "usv.surface") why = "waterway return requires a dedicated route";
          else if (isAir(v.spec.type)) {
            if (v.report.energy < this.sim.bingo(v.report, v.report.pos)) why = "insufficient return reserve";
          } else {
            const route = this.rt(v.report.pos, this.sim.home(v));
            if (!route) why = "no permitted return route";
            else if (v.report.energy - this.routeStats(v.profile, route, v.report.payload?.kg ?? 0).energy < RESERVE) why = "insufficient return reserve";
          }
        }
        if (why || !v) result.results.push({ vehicle: id, state: "rejected", detail: why ?? "unknown vehicle" });
        else {
          this.sim.cmdRtb(id, "operator group order", this.edgeFactor);
          used.add(id);
          result.results.push({ vehicle: id, state: "confirmed", detail: "Return order accepted; arrival not yet verified" });
        }
      }
    } else {
      const tasks = [...new Set(command.tasks ?? [])].map((id) => this.sim.tasks.get(id));
      for (const task of tasks.filter((t): t is Task => !!t).sort((a, b) => a.priority - b.priority || (a.deadline ?? Infinity) - (b.deadline ?? Infinity))) {
        if (task.type !== "deliver" || task.status !== "pending" || task.assignee) continue;
        // Group assignment only uses free selected vehicles; it never steals an existing delivery.
        const available = new Set([...selected].filter((id) => !used.has(id) && !this.sim.vehicle(id)?.report.taskId));
        const option = this.deliveryOptions(task, used, available).filter((o) => o.feasible)
          .sort((a, b) => a.cost - b.cost)[0];
        if (!option) continue;
        option.run(); used.add(option.vehicle);
        result.results.push({ vehicle: option.vehicle, task: task.id, state: "confirmed", detail: "Task order accepted; completion not yet verified" });
      }
      result.unassignedTasks = (command.tasks ?? []).filter((id) => !result.results.some((r) => r.task === id));
      for (const id of selected) if (!used.has(id)) result.results.push({ vehicle: id, state: "rejected", detail: this.unusable(id) ?? "No selected pending delivery is feasible for this free vehicle" });
    }
    // Pending suggestions based on the old assignments must not survive a manual group order.
    for (const p of this.proposals) for (const issue of p.issues) {
      if (!p.changes.some((c) => issue.changeIds.includes(c.id) && used.has(c.vehicle))) continue;
      for (const c of p.changes) if (issue.changeIds.includes(c.id) && c.status === "pending") c.status = "superseded";
      this.handled.delete(issue.key);
    }
    this.version++;
    return result;
  }

  /** Only authoritative dispatch receipts establish that a previous order was interrupted. */
  confirmGroup(result: GroupResult) {
    const accepted = new Set(result.results.filter((r) => r.state === "confirmed").map((r) => r.vehicle));
    for (const proposal of this.proposals) for (const change of proposal.changes) {
      if (!accepted.has(change.vehicle) || change.status !== "approved" || change.achievedT !== undefined
        || change.execution?.state === "completed" || change.execution?.state === "failed" || change.execution?.state === "interrupted") continue;
      const text = `Interrupted by operator group order (${result.requestId})`;
      change.execution = { state: "interrupted", updatedT: this.sim.t, detail: text };
      change.progress = { state: "interrupted", text };
    }
    this.version++;
  }

  checkpoint() {
    return { authority: this.authority, authoritySince: this.authoritySince, proposals: this.proposals, constraints: this.constraints, version: this.version,
      handled: [...this.handled], unsolved: [...this.unsolved], constraintEdges: [...this.constraintEdges],
      overriddenTasks: [...this.overriddenTasks], seq: this.seq, letter: this.letter, constraintSeq: this.constraintSeq, constraintRevision: this.constraintRevision };
  }

  restore(raw: unknown) {
    const saved = raw as ReturnType<Planner["checkpoint"]>;
    this.authority = saved.authority ?? "ask-all";
    this.authoritySince = saved.authoritySince ?? 0;
    this.proposals = saved.proposals;
    this.constraints = saved.constraints;
    this.version = saved.version + 1;
    this.handled = new Map(saved.handled);
    this.unsolved = new Map(saved.unsolved);
    this.constraintEdges = new Map(saved.constraintEdges);
    this.avoidEdges = new Set([...this.constraintEdges.values()].flat());
    this.blockedEdges = new Set(this.constraints.filter((c) => c.kind === "block-route").flatMap((c) => this.constraintEdges.get(c.id) ?? []));
    this.overriddenTasks = new Set(saved.overriddenTasks);
    this.seq = saved.seq; this.letter = saved.letter; this.constraintSeq = saved.constraintSeq;
    this.constraintRevision = saved.constraintRevision;
    for (const p of this.proposals) {
      for (const c of p.changes) {
        if (c.status === "pending") c.status = "superseded";
        if (c.execution?.state === "sent") c.execution = { state: "unknown", updatedT: this.sim.t, detail: "Worker restarted before receipt" };
      }
      for (const issue of p.issues) this.handled.delete(issue.key);
    }
  }

  /** Travel-time multiplier per road edge from operator constraints (A* edge cost). */
  edgeFactor = (e: number) => (this.blockedEdges.has(e) ? Infinity : this.avoidEdges.has(e) ? 25 : 1) * this.envFactor(e);

  // ---- route cache for one planning pass: the same road legs are asked for many times (e.g. base → 2nd Company
  // for every rover waiting at base, the way back from a destination for every candidate)
  private routeCache = new Map<string, ReturnType<Simulation["roads"]["route"]>>();
  private fnIds = new WeakMap<object, number>();
  private fnSeq = 0;
  private rt(from: LonLat, to: LonLat, f: (e: number) => number = this.edgeFactor) {
    let id = this.fnIds.get(f);
    if (id === undefined) this.fnIds.set(f, (id = ++this.fnSeq));
    const key = `${id}|${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`;
    if (!this.routeCache.has(key)) this.routeCache.set(key, this.sim.roads.route(from, to, f));
    return this.routeCache.get(key)!;
  }
  private readonly anyRoad = () => 1;
  /** "prefer recently scouted roads" factor, rebuilt each planning pass (scouting changes over time) */
  private scoutedFactor: ((e: number) => number) | undefined;

  /** Known weather and road damage on an edge, as an A* time multiplier (Infinity = known blocked). */
  private envCache = new Map<number, ReturnType<typeof roadEffect>>();
  private envKey = "";
  private roadFx(e: number) {
    const env = this.sim.known;
    const key = `${env.roads.length}:${env.weather.length}:${JSON.stringify(env.roads.map((r) => r.id))}:${env.weather.map((w) => `${w.id}${w.rain}`).join()}`;
    if (key !== this.envKey) { this.envKey = key; this.envCache.clear(); }
    let fx = this.envCache.get(e);
    if (!fx) { fx = roadEffect(env, this.sim.roads.roughness(e), this.sim.roads.edgeMid(e)); this.envCache.set(e, fx); }
    return fx;
  }
  private envFactor(e: number) {
    const fx = this.roadFx(e);
    return fx.blocked ? Infinity : 1 / fx.speedFactor;
  }

  /**
   * Time and energy for this vehicle along a route, with its cruise speed and load and the KNOWN weather and road
   * conditions on each segment. Returns plain-language notes on conditions that make it slower than normal.
   */
  private routeStats(pf: VehicleProfile, route: { path: LonLat[]; segSpeed: number[]; segEdge?: number[] }, kg = 0) {
    let etaS = 0, energy = 0;
    const notes = new Set<string>();
    const gf = groundFactor(pf, kg);
    const cold = coldFactor(weatherAt(this.sim.known, route.path[0] ?? this.sim.fsp).temperatureC);
    for (let i = 0; i < route.segSpeed.length; i++) {
      const d = haversineM(route.path[i], route.path[i + 1] ?? route.path[i]);
      const e = route.segEdge?.[i] ?? -1;
      const fx = e >= 0 ? this.roadFx(e) : null;
      if (fx?.note && !fx.blocked) notes.add(fx.note);
      etaS += d / ((route.segSpeed[i] * gf * (fx && !fx.blocked ? fx.speedFactor : 1)) / 3.6);
      energy += energyForMetres(pf, d, kg) * (fx?.energyFactor ?? 1) * cold;
    }
    return { etaS, energy, notes: [...notes] };
  }

  /** Current state of a problem: if it changes, the problem is looked at again. */
  private sig(key: string): string {
    const [kind, ref] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "task") { const t = this.sim.tasks.get(ref); return t ? `${t.status}|${t.assignee}|${t.note ?? ""}` : "gone"; }
    if (kind === "energy" || kind === "recovery") return String(this.sim.vehicle(ref)?.epoch ?? -1);
    return "";
  }
  private markHandled(key: string) { this.handled.set(key, this.sig(key)); }
  /** blockages already proposed a re-route for ("vehicle:edge") */
  private reroutes = new Set<string>();
  /** problems with no feasible solution, parked until their state or the available fleet changes */
  private unsolved = new Map<string, string>();
  /** Observed-only snapshot of who could take work, with position (~1 km) and energy (10 %) buckets. */
  private fleetSig(): string {
    return this.sim.vehicles.filter((v) => !this.unusable(v.spec.id) && !v.report.taskId && v.report.status !== "rtb" && !v.report.faults.length)
      .map((v) => `${v.spec.id}@${Math.round(v.report.pos[0] * 60)},${Math.round(v.report.pos[1] * 100)}:${Math.round(v.report.energy * 10)}${v.report.status === "landed" && v.report.energy < 0.9 ? "~" : ""}`).join(",");
  }

  /**
   * Latest time to approve sending a rover home before it can no longer make it: the energy margin shrinks
   * about twice as fast as it drives on (it uses energy and gets further away).
   */
  private decideByHome(pf: VehicleProfile, r: VehicleState, kg: number, arriveHome: number): number | undefined {
    const ms = Math.max(r.spd, 5) / 3.6; // a briefly stopped rover will drive on
    if (arriveHome <= HOME_MARGIN) return this.sim.t;
    const perS = 2 * energyForMetres(pf, ms, kg);
    return this.sim.t + Math.max(0, arriveHome - HOME_MARGIN) / perS;
  }

  /** For a task with a deadline: the latest approval that still meets it with the proposed vehicle. */
  private decideByDeadline(t: Task, o: Option | null | undefined): { decideBy?: number; decideByWhy?: string } {
    if (t.deadline === undefined || !o?.etaS) return {};
    const latest = t.deadline - o.etaS;
    return latest > this.sim.t ? { decideBy: latest, decideByWhy: `after that ${o.vehicle} can't make the ${this.local(t.deadline)} deadline` } : {};
  }

  /** Real road route from a site back to a vehicle's home base, with known conditions; null if none. */
  private backRoute(from: LonLat, pf: VehicleProfile) {
    const home = this.sim.sites.get(pf.homeBase)?.pos ?? this.sim.fsp;
    return this.rt(from, home, this.edgeFactor);
  }

  /** Is this vehicle off, broken or waiting for a crew? Then no plan may use it. */
  private unusable(id: string): string | null {
    const v = this.sim.vehicle(id);
    if (!v) return "unknown vehicle";
    if (v.destroyed) return "destroyed";
    if (v.depleted) return "out of power";
    if (v.recoveryAt !== undefined) return "awaiting recovery crew";
    if (!v.report.contact) return "no radio contact";
    if (v.report.energy < FLAT) return `battery flat (${pct(v.report.energy)})`;
    return null;
  }

  /** Check for an undecided step: like unusable(), but tolerant of a few seconds of radio dropout. */
  private stillAble(id: string): string | null {
    const v = this.sim.vehicle(id)!;
    const why = this.unusable(id);
    if (why === "no radio contact" && this.sim.t - v.report.lastContact < LOST_DEBOUNCE_S) return null;
    if (why) return why;
    const r = v.report;
    if (r.faults.includes("motor")) return "has a drive failure";
    if (["down", "stranded", "lost-link"].includes(r.status)) return `is ${r.status}`;
    if (isAir(r.type) && r.status === "rtb") return "is returning to base";
    return null;
  }

  private excluded(id: string) {
    return this.constraints.some((c) => c.kind === "exclude-vehicle" && c.vehicle === id);
  }

  private pendingVehicles(): Set<string> {
    const s = new Set<string>();
    for (const p of this.proposals) for (const c of p.changes) if (c.status === "pending") s.add(c.vehicle);
    return s;
  }

  /** Local time as on the big clock, "03:47". */
  private local(t: number) {
    const m = /([+-])(\d\d):(\d\d)$/.exec(this.sim.scenario.start);
    const off = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
    const d = new Date(Date.parse(this.sim.scenario.start) + t * 1000 + off * 60000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }
  /** "at 04:13 (in 56 min)" */
  private when(dt: number) { return `at ${this.local(this.sim.t + dt)} (in ${mins(dt)})`; }
  private posOf(id: string): LonLat | undefined { return this.sim.vehicle(id)?.report.pos; }

  private clock(t: number) {
    const d = new Date(Date.parse(this.sim.scenario.start) + t * 1000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}Z`;
  }

  // ================================================================== run
  run(triggers: string[]): Proposal | null {
    const t0 = performance.now();
    this.routeCache.clear(); this.scoutedFactor = undefined;
    // Comms problems are closed once everyone is back in contact.
    for (const k of [...this.handled.keys()]) {
      if (k.startsWith("comms:") && k.slice(6).split(",").every((id) => this.sim.vehicle(id)?.report.contact)) this.handled.delete(k);
    }
    // Undecided steps that are no longer doable make their proposal out of date.
    const stale = this.validate();
    if (stale.length) triggers = [...triggers, ...stale];
    // Undecided proposals are re-planned together with anything new: one joint optimum.
    const pendingKeys = new Set<string>();
    for (const p of this.proposals) for (const c of p.changes) {
      if (c.status === "pending") { const a = this.actions.get(c.id); if (a) pendingKeys.add(a.issue); }
    }
    const fleet = this.fleetSig();
    const isHandled = (k: string) => !pendingKeys.has(k)
      && ((this.handled.has(k) && this.handled.get(k) === this.sig(k)) || this.unsolved.get(k) === `${this.sig(k)}#${fleet}`);
    const busy = new Set<string>();
    const drafts: (Draft & { key: string; run: () => void; check: () => string | null; alts: Map<string, () => void>; edges?: number[]; covers?: string[] })[] = [];
    const issues: (Omit<Issue, "id" | "changeIds" | "story"> & { draftIdx: number[]; story?: DraftStory })[] = [];
    const needs: Need[] = [];
    const energyIssues: { vehicle: VehicleState; task?: Task; draftIdx: number; need: number; homeM: number; arriveHome: number; remM: number; backM: number; required: number; canGoHome: boolean; decideBy?: number }[] = [];

    // ---- 1a. UGVs whose battery can't finish the job: home if they can make it, otherwise recovery
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (r.type !== "ugv.tracked" || !r.contact || v.depleted || v.recoveryAt !== undefined || busy.has(r.id)) continue;
      const key = `energy:${r.id}`;
      if (isHandled(key)) continue;
      const task = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      const delivering = task && task.type === "deliver" && task.status === "assigned" && task.assignee === r.id && task.to ? task : undefined;
      const homeBound = r.status === "rtb" || (v.mode.kind === "drive" && v.mode.leg.action === "home");
      const atFsp = this.sim.atFsp(v);
      const pf = this.sim.profile(r.id), kg = r.payload?.kg ?? 0;
      let remM = 0, backM = 0, required: number;
      if (delivering) {
        remM = r.remainingM ?? 0;
        const back = this.backRoute(this.sim.site(delivering.to!), pf);
        backM = back?.lengthM ?? haversineM(this.sim.site(delivering.to!), this.sim.fsp) * ROAD_FACTOR;
        const backE = back ? this.routeStats(pf, back, 0).energy : energyForMetres(pf, backM, 0);
        required = energyForMetres(pf, remM, kg) + backE + RESERVE; // back empty after unloading
      } else if (!atFsp && (r.energy < 0.2 || r.faults.includes("battery"))) {
        required = Infinity; // idle away from home with a weak battery: bring it in
      } else continue;
      if (r.energy >= required) continue;
      const home = atFsp ? null : this.backRoute(r.pos, pf);
      const homeM = atFsp ? 0 : home?.lengthM ?? haversineM(r.pos, this.sim.fsp) * ROAD_FACTOR;
      const homeStats = home ? this.routeStats(pf, home, kg) : null;
      const arriveHome = homeStats ? r.energy - homeStats.energy : afterDrive(pf, r.energy, homeM, kg);
      const homeS = homeStats?.etaS ?? 0;
      if (homeBound && arriveHome >= HOME_MARGIN) continue; // already on its way home and will make it
      const canGoHome = arriveHome >= HOME_MARGIN;
      const reachDest = afterDrive(pf, r.energy, remM, kg);
      const why = r.faults.includes("battery") ? "battery fault" : "low battery";
      const reasons = [
        { label: "Battery", value: `${pct(r.energy)}${r.faults.includes("battery") ? " · cell failure" : ""}`, tone: "crit" as const },
        ...(delivering ? [{ label: "Needed to finish + return", value: `${pct(required)} (${km(remM + backM)})`, tone: "crit" as const }] : []),
        { label: "Distance home", value: `${km(homeM)} → ${canGoHome ? `arrives with ${pct(arriveHome)}` : "would run flat on the way"}`, tone: canGoHome ? "ok" as const : "crit" as const },
      ];
      const ifRejected = delivering
        ? (reachDest > 0 ? `${r.id} reaches ${this.sim.siteName(delivering.to!)} with ~${pct(reachDest)} and is stranded there.` : `${r.id} runs flat on the way.`)
        : `${r.id} stays where it is with ${pct(r.energy)}.`;
      if (canGoHome) {
        drafts.push({
          key, kind: "rtb", vehicle: r.id, task: delivering?.id,
          title: `${r.id} returns to the FSP`,
          summary: delivering ? `Battery ${pct(r.energy)} is not enough to finish and come back.` : `Battery ${pct(r.energy)}: bring it home to recharge.`,
          reasons,
          alternatives: delivering ? [{ vehicle: `${r.id} continues`, value: reachDest > 0 ? `arrives with ${pct(reachDest)}` : "runs flat en route", note: `then cannot drive back ${km(backM)}`, feasible: false }] : [],
          ifRejected, path: home?.path, etaS: home ? homeS : undefined,
          before: delivering ? this.sim.currentPath(r.id) : undefined,
          timeline: [
            { label: "→ FSP", kind: "drive", startS: 0, endS: homeS },
            ...(r.faults.includes("battery") ? [{ label: "pack swap", kind: "wait" as const, startS: homeS, endS: homeS + PACK_SWAP_S }] : []),
          ],
          run: () => this.sim.cmdRtb(r.id, why, this.edgeFactor),
          check: () => {
            const x = this.sim.vehicle(r.id)!.report;
            const back = this.backRoute(x.pos, pf);
            const need = back ? this.routeStats(pf, back, x.payload?.kg ?? 0).energy : energyForMetres(pf, haversineM(x.pos, this.sim.fsp) * ROAD_FACTOR, x.payload?.kg ?? 0);
            return this.unusable(r.id) ?? (x.energy - need < 0 ? "no longer has the energy to get home" : null);
          },
          alts: new Map(),
        });
      } else {
        drafts.push({
          key, kind: "recovery", vehicle: r.id, task: delivering?.id,
          title: `${r.id} stops and calls the recovery crew`,
          summary: `Too little battery to get home (${pct(r.energy)} for ${km(homeM)}): it stops safely and the recovery crew recharges it on site.`,
          reasons,
          alternatives: [{ vehicle: `${r.id} drives home`, value: "runs flat on the way", note: `needs ${pct(energyForMetres(pf, homeM, kg))}`, feasible: false }],
          ifRejected,
          before: this.sim.currentPath(r.id),
          timeline: [{ label: "stop · crew en route", kind: "wait", startS: 0, endS: RECOVERY_GROUND_S }],
          run: () => this.sim.cmdRecovery(r.id),
          check: () => { const x = this.sim.vehicle(r.id)!; return x.destroyed ? "destroyed" : x.recoveryAt !== undefined ? "recovery already requested" : null; },
          alts: new Map(),
        });
      }
      busy.add(r.id);
      if (delivering) needs.push({ kind: "deliver", key: `task:${delivering.id}`, task: delivering, freedFrom: r.id });
      energyIssues.push({ vehicle: r, task: delivering, draftIdx: drafts.length - 1, need: delivering ? needs.length - 1 : -1, homeM, arriveHome, remM, backM, required, canGoHome, decideBy: canGoHome ? this.decideByHome(pf, r, kg, arriveHome) : undefined });
    }

    // ---- 1d. vehicles that are off (out of power, forced landing): only an external crew can help
    const recoveries: { id: string; air: boolean; draftIdx: number }[] = [];
    for (const v of this.sim.vehicles) {
      if (!v.depleted || v.destroyed || v.recoveryAt !== undefined) continue;
      const key = `recovery:${v.spec.id}`;
      if (isHandled(key)) continue;
      const air = isAir(v.spec.type), id = v.spec.id;
      drafts.push({
        key, kind: "recovery", vehicle: id,
        title: air ? `Recovery team swaps ${id}'s battery` : `Recovery crew recharges ${id} on site`,
        summary: air ? "Ground team swaps the battery where it landed (~30 min); it then flies back to the FSP." : "A crew drives out with a charger and brings it back to 60% (~20 min).",
        reasons: [
          { label: "Battery", value: "0% · switched off", tone: "crit" },
          { label: "Last known position", value: `${km(haversineM(v.report.pos, this.sim.fsp))} from the FSP`, tone: "warn" },
        ],
        alternatives: [],
        ifRejected: `${id} stays off and out of every plan.`,
        timeline: [{ label: air ? "crew swapping battery" : "crew recharging", kind: "wait", startS: 0, endS: air ? RECOVERY_AIR_S : RECOVERY_GROUND_S }],
        run: () => this.sim.cmdRecovery(id),
        check: () => { const x = this.sim.vehicle(id)!; return x.destroyed ? "destroyed" : !x.depleted ? "already back in service" : x.recoveryAt !== undefined ? "recovery already requested" : null; },
        alts: new Map(),
      });
      recoveries.push({ id, air, draftIdx: drafts.length - 1 });
    }

    // ---- 1b. units out of contact: they need a relay
    const lost = this.sim.vehicles.map((v) => v.report)
      .filter((r) => !r.contact && !isAir(r.type) && r.status !== "stranded" && !r.faults.includes("radio") && this.sim.t - r.lastContact < 30 * 60);
    const relayReach = (vs: VehicleState[]) => PROFILE_DEFAULTS["uav.multirotor"].relayRangeM * 0.9
      * (vs.some((r) => this.sim.zones.some((z) => z.active && z.effects.includes("radio") && haversineM(z.center, r.pos) <= z.radiusM)) ? JAM_GROUND : 1);
    for (const cluster of clusters(lost, 9000).flatMap((c) => splitForReach(c, relayReach))) {
      if (cluster.some((r) => this.sim.t - r.lastContact < LOST_DEBOUNCE_S)) continue;
      const ids = cluster.map((r) => r.id).sort();
      const key = `comms:${ids.join(",")}`;
      if (isHandled(key)) continue;
      const at = centroid(cluster.map((r) => r.pos));
      // Only a relay on its way counts, and only if its post reaches every unit in the group. A relay already circling
      // nearby does not: if these units are still out of contact, it is out of their reach and they need another one.
      // usable link range from a relay post: where the link quality is still above "lost", minus the orbit radius
      const usable = (relayReach(cluster) / 0.9) * Math.sqrt(1 - LINK_LOST) - 300;
      const coming = this.sim.vehicles.find((v) => v.mode.kind === "goto" && v.mode.label === "relay"
        && cluster.every((r) => haversineM((v.mode as { target: LonLat }).target, r.pos) <= usable));
      if (coming) {
        // say so once: the operator must never see a unit out of contact with no word from SHEPHERD
        const m = coming.mode as { target: LonLat };
        const etaMin = Math.max(1, Math.round(haversineM(coming.state.pos, m.target) / 1000 / Math.max(10, coming.state.spd) * 60));
        this.noSolution(`cover:${key}`, `${list(ids)} out of contact: ${coming.spec.id} is already flying a relay post that will cover ${ids.length > 1 ? "them" : "it"} (about ${etaMin} min).`);
        continue;
      }
      const jammed = this.sim.zones.some((z) => z.active && haversineM(z.center, at) <= z.radiusM);
      needs.push({ kind: "relay", key, at, covers: ids, jammed });
    }

    // ---- 1b'. deliveries whose route crosses a road now KNOWN to be blocked: re-route before the rover gets there
    for (const v of this.sim.vehicles) {
      const r = v.report, m = v.mode;
      if (r.type !== "ugv.tracked" || !r.contact || m.kind !== "drive" || !r.taskId) continue;
      const task = this.sim.tasks.get(r.taskId);
      if (!task || task.type !== "deliver" || task.status !== "assigned" || task.assignee !== r.id) continue;
      const key = `task:${task.id}`;
      if (needs.some((n) => n.key === key) || busy.has(r.id)) continue;
      const ahead = (m.route.segEdge ?? []).slice(segmentAt(m.cum, m.progressM)).find((e) => e >= 0 && this.roadFx(e).blocked);
      if (ahead === undefined) continue;
      const where = this.sim.known.roads.find((c) => c.id === this.roadFx(ahead).conditionId)?.name ?? "a blocked road";
      const sig = `${r.id}:${ahead}`;
      if (this.reroutes.has(sig)) continue; // already proposed for this blockage
      this.reroutes.add(sig);
      needs.push({ kind: "deliver", key, task, blockedAhead: { vehicle: r.id, where } });
    }

    // ---- 1c. tasks waiting for a vehicle
    for (const task of this.sim.tasks.values()) {
      if (task.type === "search" && task.status === "pending") {
        const key = `task:${task.id}`;
        if (!isHandled(key) && !needs.some((n) => n.key === key)) needs.push({ kind: "search", key, task });
        continue;
      }
      if (task.type !== "deliver" || task.status !== "pending") continue;
      const key = `task:${task.id}`;
      if (isHandled(key) || needs.some((n) => n.key === key)) continue;
      needs.push({ kind: "deliver", key, task, overridden: this.overriddenTasks.has(task.id) });
    }

    // Nothing new since the undecided proposals? Keep them as they are.
    const keys = [...energyIssues.map((e) => `energy:${e.vehicle.id}`), ...recoveries.map((x) => `recovery:${x.id}`), ...needs.map((n) => n.key)];
    if (!keys.some((k) => !pendingKeys.has(k))) {
      this.carry = [...this.carry, ...triggers.filter((x) => x !== "periodic check" && !x.includes("unassigned"))].slice(-6);
      return null;
    }

    // ---- 2. options per need
    const options = needs.map((n) => {
      if (n.kind === "relay") return keepBest(this.relayOptions(n.at, n.covers, busy), CANDIDATES);
      if (n.kind === "search") return keepBest(this.searchOptions(n.task, busy), CANDIDATES);
      const opts = this.deliveryOptions(n.task, busy);
      // blocked road ahead: the same rover takes another road (it already has the cargo); others only if it can't
      if (n.blockedAhead) {
        const same = opts.filter((o) => o.vehicle === n.blockedAhead!.vehicle && o.feasible);
        if (same.length) return [...same, ...opts.filter((o) => o.vehicle !== n.blockedAhead!.vehicle).map((o) => ({ ...o, feasible: false, note: `${n.blockedAhead!.vehicle} can re-route with the cargo already on board` }))];
      }
      return opts;
    });
    // ---- 3. ranked objective: [primary deadlines missed, value lost, cost], in the scenario's order
    const obj: Objective = this.sim.scenario.objective ?? DEFAULT_OBJECTIVE;
    const value = (p: number) => obj.taskValue[String(p)] ?? 0;
    const primary = (p: number) => p <= obj.primaryMaxPriority;
    type Canon = { deadlines: number; value: number; cost: number };
    const toVec = (c: Canon) => obj.order.map((k) => c[k]);
    const optCanon = (n: Need, o: Option): Canon => ({
      deadlines: n.kind !== "relay" && primary(n.task.priority) && (o.breakdown?.some((b) => b.label === "Lateness" && b.value > 0) ?? false) ? 1 : 0,
      value: o.dropsPriority !== undefined ? value(o.dropsPriority) : 0,
      cost: o.cost,
    });
    const unservedCanon: Canon[] = needs.map((n) => n.kind !== "relay"
      ? { deadlines: primary(n.task.priority) ? 1 : 0, value: value(n.task.priority), cost: UNSERVED[n.task.priority] ?? 1500 }
      : { deadlines: 0, value: obj.relayValuePerUnit * n.covers.length, cost: RELAY_UNSERVED_PER_UNIT * n.covers.length });
    needs.forEach((n, i) => { for (const o of options[i]) if (o.feasible) o.vec = toVec(optCanon(n, o)); });
    const unserved = unservedCanon.map(toVec);

    // ---- 4. choose: exact optimum by branch and bound (vehicles used at most once), or a baseline
    // branch and bound proves the optimum and shows its search; past the node budget (large fleets with many
    // near-identical vehicles) the Hungarian algorithm gives the same exact optimum in polynomial time
    // optional time-limited search (Vincenzo): feasible plan first, improved until the budget, labelled honestly
    const anytime = this.searchBudget ? anytimeAssignment(options, unserved, this.searchBudget) : null;
    const bbRun = anytime ? { ...anytime, aborted: false } : branchAndBound(options, unserved, NODE_BUDGET);
    const bb = bbRun.aborted ? { ...bbRun, ...hungarianChoice(options, unserved), hungarian: true } : { ...bbRun, hungarian: false };
    const greedyPick = greedyChoice(options, unserved);
    const result = this.strategy === "greedy" ? { ...bb, choice: greedyPick.choice }
      : this.strategy === "priority-rule" ? { ...bb, choice: priorityRuleChoice(options, needs.map((n) => (n.kind !== "relay" ? n.task.priority : 2))).choice }
      : bb;
    const outcome = (choice: number[]): Canon => choice.reduce<Canon>((acc, j, i) => {
      const c = j >= 0 ? optCanon(needs[i], options[i][j]) : unservedCanon[i];
      return { deadlines: acc.deadlines + c.deadlines, value: acc.value + c.value, cost: acc.cost + c.cost };
    }, { deadlines: 0, value: 0, cost: 0 });
    const chosenOutcome = outcome(result.choice), greedyOutcome = outcome(greedyPick.choice);

    // ---- what if the operator picked another vehicle? Re-plan with it enforced and compare WHOLE outcomes
    const whatIf = new Map<Option, string>();
    const short = (n: Need) => n.kind === "relay" ? "the relay" : n.kind === "search" ? "the search" : `the ${n.task.cargo?.kind ?? "delivery"}`;
    if (this.strategy === "optimal" && needs.length <= 6 && options.flat().filter((o) => o.feasible).length <= 80) {
      needs.forEach((n, i) => {
        const pickedI = result.choice[i] >= 0 ? options[i][result.choice[i]] : null;
        const alts = options[i].filter((o) => o.feasible && o !== pickedI).sort((a, b) => (lexLess(a.vec ?? [a.cost], b.vec ?? [b.cost]) ? -1 : 1)).slice(0, 3);
        for (const alt of alts) {
          const forced = options.map((os, k) => (k === i ? os.map((o) => (o === alt ? o : { ...o, feasible: false })) : os));
          let rr: { choice: number[] } = branchAndBound(forced, unserved, NODE_BUDGET);
          if ((rr as { aborted?: boolean }).aborted) rr = hungarianChoice(forced, unserved);
          const out2 = outcome(rr.choice);
          const bits: string[] = [];
          const dd = out2.deadlines - chosenOutcome.deadlines, dv = out2.value - chosenOutcome.value, dc = out2.cost - chosenOutcome.cost;
          if (dd) bits.push(dd > 0 ? `${dd} more urgent deadline${dd > 1 ? "s" : ""} missed` : `${-dd} fewer urgent deadlines missed`);
          if (Math.abs(dv) > 1e-6) bits.push(dv > 0 ? `more work left undone (${Math.round(dv)} pts)` : `more work done (${Math.round(-dv)} pts)`);
          needs.forEach((m, k) => {
            const a = result.choice[k] >= 0 ? options[k][result.choice[k]] : null, b = rr.choice[k] >= 0 ? options[k][rr.choice[k]] : null;
            if (a && !b) bits.push(`${short(m)} left without a vehicle`);
            else if (!a && b) bits.push(`${short(m)} gets a vehicle`);
            else if (a && b && a.etaS !== undefined && b.etaS !== undefined && Math.abs(b.etaS - a.etaS) >= 60) bits.push(`${short(m)} ${mins(Math.abs(b.etaS - a.etaS))} ${b.etaS > a.etaS ? "later" : "earlier"}`);
          });
          if (!bits.length && Math.abs(dc) < 1) { whatIf.set(alt, "same outcome: equally good"); continue; }
          bits.push(`plan cost ${dc >= 0 ? "+" : ""}${Math.round(dc)}`);
          whatIf.set(alt, bits.join("; "));
        }
      });
    }

    // ---- 4. turn the chosen options into steps and plain-language issues
    const chosen = result.choice.map((j, i) => (j >= 0 ? options[i][j] : null));
    const needLabel = (n: Need) => n.kind === "relay" ? `the relay for ${list(n.covers)}` : n.kind === "search" ? `the search: ${n.task.label.toLowerCase()}` : `the ${n.task.cargo?.kind ?? "delivery"} to ${this.sim.siteName(n.task.to!)}`;
    /** what else in this plan a vehicle is used for */
    const usedFor = (vehicle: string, except: number) => {
      const k = chosen.findIndex((x, j) => j !== except && x?.vehicle === vehicle);
      return k >= 0 ? needLabel(needs[k]) : undefined;
    };
    const stepFor = (i: number): number | null => {
      const o = chosen[i];
      if (!o?.draft) return null;
      const need = needs[i];
      const feasibleAlts = options[i].filter((x) => x.feasible && x !== o);
      const runnerUp = feasibleAlts.sort((x, y) => x.cost - y.cost)[0];
      drafts.push({
        ...o.draft,
        whyNot: runnerUp ? whyNot(o, runnerUp, usedFor(runnerUp.vehicle, i)) : `Only ${o.vehicle} can do it right now.`,
        handoff: need.kind === "deliver" && need.freedFrom && need.task.cargo
          ? { from: need.freedFrom, to: o.vehicle, what: `${need.task.cargo.kg} kg ${need.task.cargo.kind}` } : undefined,
        alternatives: (() => {
          // every vehicle that could do it, plus the first few that can't (with why); the rest in one summary line
          const shown = options[i].filter((x) => x !== o && !x.hidden);
          const cant = shown.filter((x) => !x.feasible);
          const more = options[i].filter((x) => x.hidden).length + Math.max(0, cant.length - MAX_UNABLE_LISTED);
          return [
            ...shown.filter((x) => x.feasible).map((x) => toAlt(x, o, whatIf.get(x))),
            ...cant.slice(0, MAX_UNABLE_LISTED).map((x) => toAlt(x, o, whatIf.get(x))),
            ...(more > 0 ? [{ vehicle: `+${more} more`, value: "—", note: "farther away, busy or unable", feasible: false }] : []),
          ];
        })(),
        key: need.key, run: o.run, check: o.check ?? (() => this.stillAble(o.vehicle)), edges: o.edges,
        alts: new Map(feasibleAlts.map((x) => [x.vehicle, x.run])),
        covers: need.kind === "relay" ? need.covers : undefined,
      });
      return drafts.length - 1;
    };

    /** Why a human should decide; empty means routine (nothing is given up). */
    const tradeoffs = (o: Option | null | undefined, task?: Task, overridden?: boolean): string[] => {
      const why: string[] = [];
      if (task?.priority === 1) why.push("P1 life-critical request");
      if (o?.drops) why.push(`takes ${o.vehicle} off ${o.drops}`);
      const late = task?.deadline !== undefined && o?.etaS !== undefined ? this.sim.t + o.etaS - task.deadline : 0;
      if (late > 0) why.push(`arrives ${mins(late)} after the deadline`);
      if (overridden) why.push("re-plan after your override");
      return why;
    };

    // energy problems (RTB + who takes the load)
    for (const e of energyIssues) {
      const take = e.need >= 0 ? chosen[e.need] : null;
      const takeIdx = e.need >= 0 ? stepFor(e.need) : null;
      const idx = [e.draftIdx, ...(takeIdx !== null ? [takeIdx] : [])];
      const recon = take ? this.reconStep(needs[e.need] as Extract<Need, { kind: "deliver" }>, take, busy, drafts) : null;
      if (recon !== null) idx.push(recon);
      const cargo = e.task?.cargo;
      const low = `${e.vehicle.faults.includes("battery") ? "A battery cell failed" : "Its battery is too low"}: ${pct(e.vehicle.energy)} left`;
      const first = e.canGoHome
        ? `${e.vehicle.id} returns to the FSP now (${km(e.homeM)}, arrives with ${pct(e.arriveHome)}).`
        : `${e.vehicle.id} stops where it is and the recovery crew recharges it on site (~20 min); it can't make the ${km(e.homeM)} home.`;
      const id = e.vehicle.id;
      const failing = e.vehicle.faults.includes("battery");
      const steps: (StoryStep & { d?: number })[] = [{
        vehicle: id, d: e.draftIdx,
        text: e.canGoHome
          ? `turns around and drives back to base, arriving ${this.when(drafts[e.draftIdx].etaS ?? 0)}${failing ? ", where its broken battery is replaced" : ""}`
          : "stops where it is and gets a repair crew, who recharge it on the spot (about 20 min)",
      }];
      if (take && takeIdx !== null) steps.push({ vehicle: take.vehicle, text: take.plain ?? "takes over the delivery", d: takeIdx });
      if (recon !== null) steps.push({ vehicle: drafts[recon].vehicle, text: `flies over that route first to check it is safe`, d: recon });
      const late = e.task?.deadline !== undefined && take?.etaS !== undefined ? this.sim.t + take.etaS - e.task.deadline : undefined;
      const story: DraftStory = {
        headline: failing ? `${id}'s battery is failing` : `${id} is running out of battery`,
        what: e.task
          ? `It has ${pct(e.vehicle.energy)} left, but finishing its delivery and driving back would need ${pct(e.required)}. If it carries on, it gets stuck.`
          : `It has only ${pct(e.vehicle.energy)} left and is ${km(e.homeM)} from base.`,
        steps,
        result: !e.task ? `${id} is safe ${e.canGoHome ? "at base" : "and recharged"} instead of getting stuck.`
          : take ? `The ${cargo?.kind} still reaches ${plainSite(this.sim.siteName(e.task.to!))} ${this.when(take.etaS ?? 0)}${late !== undefined && late > 0 ? `, ${mins(late)} late` : ""}, and ${id} doesn't get stuck.`
          : `${id} is safe, but nobody can take the ${cargo?.kind} right now; SHEPHERD tries again as soon as a vehicle is free.`,
        tone: take || !e.task ? (late !== undefined && late > 0 ? "warn" : "ok") : "warn",
        focus: [e.vehicle.pos, this.sim.fsp, ...(e.task?.to ? [this.sim.site(e.task.to)] : []), ...(take ? [this.posOf(take.vehicle)!].filter(Boolean) : [])],
      };
      issues.push({
        kind: "energy", key: `energy:${e.vehicle.id}`, draftIdx: idx, story,
        decideBy: e.decideBy, decideByWhy: e.decideBy !== undefined ? `after that ${e.vehicle.id} can no longer get home` : undefined, needsYou: take ? tradeoffs(take, e.task) : [],
        problem: e.task
          ? `${e.vehicle.id} can't finish delivering ${cargo?.kg} kg of ${cargo?.kind} to ${this.sim.siteName(e.task.to!)}.`
          : `${e.vehicle.id} is low on battery away from the FSP.`,
        cause: e.task
          ? `${low}, but it needs ${pct(e.required)} to drive the last ${km(e.remM)} and come back ${km(e.backM)}.`
          : `${low}, ${km(e.homeM)} from home.`,
        solution: first + (e.task
          ? " " + (take ? `${take.phrase}.` : `No other vehicle can take the ${cargo?.kind} right now; it waits in the queue and SHEPHERD re-plans when one frees up.`)
          : ""),
      });
    }

    // vehicles that are off
    for (const x of recoveries) {
      issues.push({
        kind: "recovery", key: `recovery:${x.id}`, draftIdx: [x.draftIdx], needsYou: [],
        story: {
          headline: `${x.id} has a dead battery`,
          what: x.air ? "It ran out of power and made an emergency landing. It is switched off." : "Its battery is empty, so it is switched off: it can't move or use its radio.",
          steps: [{ vehicle: x.id, d: x.draftIdx, text: x.air ? "gets a ground team, who swap its battery where it landed; it then flies back to base (about 30 min)" : "gets a repair crew, who drive out and recharge it where it is (about 20 min)" }],
          result: `${x.id} is back in service in about ${x.air ? 30 : 20} min. Until then, no plan can use it.`,
          tone: "ok",
          focus: [this.posOf(x.id)!].filter(Boolean),
        },
        problem: `${x.id} is out of power and switched off.`,
        cause: x.air
          ? "Its battery ran flat and it made a forced landing. It can't fly, talk or take part in any plan until it is recovered."
          : "Its battery is at 0%. It can't drive, talk or take part in any plan until someone recharges it.",
        solution: x.air
          ? `Send the recovery team: they swap ${x.id}'s battery where it landed (~30 min) and it flies back to the FSP.`
          : `Send the recovery crew with a charger: ${x.id} is back in service at 60% in ~20 min.`,
      });
    }

    // comms and task problems
    needs.forEach((n, i) => {
      if (energyIssues.some((e) => e.need === i)) return;
      const o = chosen[i];
      if (n.kind === "relay") {
        const idx = stepFor(i);
        const nearest = this.nearestRelay(n.at);
        issues.push({
          kind: "comms", key: n.key, draftIdx: idx !== null ? [idx] : [], needsYou: tradeoffs(o),
          story: {
            headline: `Lost contact with ${listShort(n.covers)}`,
            what: n.jammed
              ? "Enemy radio jamming near the border is blocking their radios. Without contact they stop and wait."
              : "They are too far away for their radios to reach base. Without contact they stop and wait.",
            steps: o && idx !== null ? [{ vehicle: o.vehicle, text: o.plain ?? "flies above them as a radio relay", d: idx }] : [],
            result: o
              ? `Contact is back ${this.when(o.etaS ?? 0)} and they can carry on. ${o.vehicle} can stay about ${o.stayMin} min before changing batteries.`
              : "No aircraft is free right now. SHEPHERD tries again as soon as one is.",
            tone: o ? "ok" : "warn",
            focus: [n.at, ...(o ? [this.posOf(o.vehicle)!].filter(Boolean) : [])],
          },
          problem: `Lost radio contact with ${list(n.covers)}.`,
          cause: (n.jammed
            ? "GNSS and radio jamming near the border cut their radio range to about a quarter"
            : "They are beyond radio range")
            + (nearest ? `, so ${nearest.id} (${km(nearest.d)} away) can no longer reach them.` : ", and no relay is within reach.")
            + " They are holding position.",
          solution: o ? `${o.phrase}.` : `No aircraft can relay right now (${summarize(options[i])}). SHEPHERD re-plans when one is free.`,
        });
        if (!o) this.noSolution(n.key, `No feasible relay for ${list(n.covers)}: ${summarize(options[i])}`);
      } else if (n.kind === "search") {
        const idx = stepFor(i);
        const t = n.task;
        const late = t.deadline !== undefined && o?.etaS !== undefined ? this.sim.t + o.etaS - t.deadline : undefined;
        issues.push({
          kind: "task", key: n.key, draftIdx: idx !== null ? [idx] : [], needsYou: tradeoffs(o, t),
          ...this.decideByDeadline(t, o),
          story: {
            headline: `${t.priority === 1 ? "Urgent search" : "Search"}: ${t.label.replace(/^Search (for )?(a |an |the )?/i, "")}`,
            what: `${t.requester ? `${t.requester} asks` : "A unit asks"} for an aircraft to sweep a ${km(t.area!.radiusM * 2)}-wide area${t.deadline !== undefined ? ` by ${this.local(t.deadline)}` : ""}.`,
            steps: o && idx !== null ? [{ vehicle: o.vehicle, text: o.plain ?? "searches the area", d: idx }] : [],
            result: o ? `Area searched ${this.when(o.etaS ?? 0)}` + (late === undefined ? "." : late > 0 ? `: ${mins(late)} after the deadline.` : `: ${mins(-late)} before the deadline.`)
              : "No aircraft can search right now. SHEPHERD tries again as soon as one is free.",
            tone: !o ? "warn" : late !== undefined && late > 0 ? "warn" : "ok",
            focus: [t.area!.center, ...(o ? [this.posOf(o.vehicle)!].filter(Boolean) : [])],
          },
          problem: `Search request: ${t.label}.`,
          cause: t.requester ? `Requested by ${t.requester}.` : "Requested by a unit.",
          solution: o ? `${o.phrase}.` : `No aircraft can search right now (${summarize(options[i])}).`,
        });
        if (!o) this.noSolution(n.key, `No aircraft can search now: ${summarize(options[i])}`);
      } else {
        const idx = stepFor(i);
        const steps = idx !== null ? [idx] : [];
        if (o) { const r = this.reconStep(n, o, busy, drafts); if (r !== null) steps.push(r); }
        // a route beyond radio range: the rover stops when it loses contact, so a relay goes with it (or we say so)
        const escort = o ? this.relayEscort(n, o, busy, drafts) : null;
        if (escort && idx !== null && o?.runCarryOn) {
          drafts[idx].run = o.runCarryOn;
          (drafts[idx] as { carryOn?: boolean }).carryOn = true;
          drafts[idx].reasons = [...(drafts[idx].reasons ?? []), { label: "Out of radio range", value: `${escort.text}: keeps driving its approved route and reports back in range`, tone: "warn" }];
        }
        if (escort?.idx !== undefined) steps.push(escort.idx);
        // the blocked rover hands its load over: it must not keep driving into the blockage
        let handBack: number | null = null;
        if (n.blockedAhead && o && o.vehicle !== n.blockedAhead.vehicle) {
          const id = n.blockedAhead.vehicle, pfb = this.sim.profile(id), rb = this.sim.vehicle(id)!.report;
          const home = this.backRoute(rb.pos, pfb);
          drafts.push({
            key: n.key, kind: "rtb", vehicle: id, task: n.task.id,
            title: `${id} returns to the FSP`,
            summary: `The road ahead is blocked and ${id} can't afford the detour; ${o.vehicle} takes the load.`,
            reasons: [{ label: "Road ahead", value: n.blockedAhead.where, tone: "crit" }, { label: "Battery", value: pct(rb.energy), tone: "warn" }],
            alternatives: [],
            ifRejected: `${id} keeps driving and gets stuck at ${n.blockedAhead.where}.`,
            path: home?.path, etaS: home ? this.routeStats(pfb, home, rb.payload?.kg ?? 0).etaS : undefined,
            run: () => this.sim.cmdRtb(id, "road ahead blocked", this.edgeFactor),
            check: () => this.stillAble(id),
            alts: new Map(),
          });
          busy.add(id);
          handBack = drafts.length - 1;
          steps.unshift(handBack);
        }
        const t = n.task;
        const due = t.deadline !== undefined ? `, needed by ${this.clock(t.deadline)}` : "";
        issues.push({
          kind: "task", key: n.key, draftIdx: steps, needsYou: [...tradeoffs(o, t, n.overridden), ...(o && escort && escort.idx === undefined ? [`${o.vehicle} drives ${escort.text} with no relay: you will not see it there`] : [])],
          ...this.decideByDeadline(t, o),
          story: ((): DraftStory => {
            const to = plainSite(this.sim.siteName(t.to!));
            const late = t.deadline !== undefined && o?.etaS !== undefined ? this.sim.t + o.etaS - t.deadline : undefined;
            const isNew = !n.overridden && t.createdT > 0 && !!t.requester && !t.note;
            return {
              headline: n.blockedAhead ? `The road ahead of ${n.blockedAhead.vehicle} is blocked`
                : n.overridden ? `Find another way to ${to}`
                : isNew ? `${t.priority === 1 ? "Urgent request" : "New request"}: ${t.cargo?.kind === "medical" ? "medical supplies" : t.cargo?.kind} for ${to}`
                : `Nobody is delivering the ${t.cargo?.kind} to ${to}`,
              what: n.blockedAhead ? `${n.blockedAhead.where} has been reported on its way to ${to}. If it carries on, it gets stuck there with the ${t.cargo?.kind}.`
                : n.overridden ? "You said the suggested road is watched by the enemy, so SHEPHERD looks for a route that avoids it."
                : isNew ? `They need ${t.cargo?.kg} kg of ${t.label.replace(/^Deliver \d+ kg /, "").replace(/ to .*$/, "").replace("C-UAS drone", "counter-drone").replace("C-UAS", "counter-drone")}${t.deadline !== undefined ? ` by ${this.local(t.deadline)}` : ""}.`
                : `${t.note ?? "Its vehicle had to drop it"}, so the ${t.cargo?.kg} kg of ${t.cargo?.kind} is waiting.`,
              steps: [
                ...(handBack !== null ? [{ vehicle: n.blockedAhead!.vehicle, text: "turns back to base on a road that avoids the blockage", d: handBack }] : []),
                ...(o && idx !== null ? [{ vehicle: o.vehicle, text: o.plain ?? "delivers it", d: idx }] : []),
                ...steps.slice(1).filter((d) => drafts[d].kind === "recon").map((d) => ({ vehicle: drafts[d].vehicle, text: "flies over the route first to check it is safe", d })),
                ...(escort?.idx !== undefined ? [{ vehicle: drafts[escort.idx].vehicle, text: `flies a relay post so you can still see ${o!.vehicle} where its route leaves radio range (${escort.text})`, d: escort.idx }] : []),
              ],
              result: o
                ? `Arrives ${this.when(o.etaS ?? 0)}` + (late === undefined ? "." : late > 0 ? `: ${mins(late)} after the deadline.` : `: ${mins(-late)} before the deadline.`)
                  + (escort ? ` Its route leaves radio range (${escort.text}): it keeps driving its approved route and reports back when in range${escort.idx === undefined ? "; no aircraft is free to relay, so you will not see it out there" : ""}.` : "")
                : "No vehicle is free right now. SHEPHERD tries again as soon as one is.",
              tone: !o ? "warn" : late !== undefined && late > 0 ? "warn" : "ok",
              focus: [this.sim.site(t.to!), ...(o ? [this.posOf(o.vehicle)!].filter(Boolean) : [])],
            };
          })(),
          problem: n.blockedAhead
            ? `The road ahead of ${n.blockedAhead.vehicle} is blocked (${n.blockedAhead.where}).`
            : n.overridden
            ? `Re-plan: ${t.label}.`
            : t.createdT > 0 && t.requester && !t.note ? `New P${t.priority} request: ${t.label}${due}.`
            : `Nobody is delivering the ${t.cargo?.kg} kg of ${t.cargo?.kind} to ${this.sim.siteName(t.to!)} any more.`,
          cause: n.blockedAhead ? `It was reported on ${n.blockedAhead.vehicle}'s route; carrying on would leave the ${t.cargo?.kind} stuck there.`
            : n.overridden
            ? "You flagged the suggested route as under enemy observation, so it must be avoided."
            : t.note ? `${t.note}.` : t.requester ? `Requested by ${t.requester}.` : "Its vehicle had to drop it.",
          solution: o
            ? `${o.phrase}.` + steps.slice(1).map((d) => ` ${drafts[d].summary}`).join("")
            : `No vehicle can take it right now (${summarize(options[i])}). SHEPHERD re-plans when one frees up.`,
        });
        if (!o) this.noSolution(n.key, `No vehicle can take ${t.label} now: ${summarize(options[i])}`);
      }
    });

    // Park problems nobody can solve right now; they come back when a vehicle frees up.
    for (const x of issues) if (!x.draftIdx.length) this.unsolved.set(x.key, `${this.sig(x.key)}#${fleet}`);
    let causes = [...this.carry, ...triggers.filter((x) => x !== "periodic check" && !x.includes("unassigned"))];
    // Same steps as what the operator is already looking at? Then keep that proposal: no churn.
    const pendingNow = this.proposals.flatMap((p) => p.changes.filter((c) => c.status === "pending"));
    const stepSig = (xs: { kind: string; vehicle: string; task?: string }[]) => xs.map((c) => `${c.kind}:${c.vehicle}:${c.task ?? ""}`).sort().join("|");
    if (pendingNow.length && this.proposalConstraintRevision === this.constraintRevision && stepSig(pendingNow) === stepSig(drafts)) {
      this.carry = causes.slice(-6);
      return null;
    }
    // Otherwise the new plan replaces them.
    const superseded: string[] = [];
    for (const p of this.proposals) {
      let touched = false;
      for (const c of p.changes) if (c.status === "pending") { c.status = "superseded"; touched = true; }
      if (touched) superseded.push(p.label);
    }
    if (superseded.length) { this.version++; causes = [...causes, superseded.length > 1 ? `replaces ${superseded.length} earlier plans` : "replaces the earlier plan"]; }
    if (!drafts.length) {
      this.carry = causes.slice(-6);
      return null;
    }
    this.carry = [];

    // baselines are feasible plans, not optimal ones; the exact methods (branch and bound, Hungarian) prove optimality
    const quality: NonNullable<SearchStats["quality"]> = this.strategy !== "optimal" ? "feasible" : anytime?.quality ?? "proven-optimal";
    const qualityLabel = { feasible: "Feasible assignment", "best-within-budget": "Best assignment found within search budget", "proven-optimal": "Proven optimal assignment under the cost model" }[quality];
    const search: SearchStats = {
      method: this.strategy === "optimal"
        ? this.searchBudget ? `${qualityLabel}, ranked: ${obj.order.join(" → ")} · A* road routing` : `${bb.hungarian ? "Hungarian algorithm (exact assignment; branch and bound stopped at its node budget)" : "Branch and bound over all vehicle assignments"}, ranked: ${obj.order.join(" → ")} · A* road routing`
        : this.strategy === "greedy" ? "Greedy baseline: most valuable need first, best free vehicle" : "Priority rule baseline: highest priority first, soonest vehicle",
      quality,
      ...(anytime ? { firstFeasibleMs: anytime.firstFeasibleMs, searchMs: anytime.searchMs } : {}),
      needs: needs.length, plansEvaluated: result.plans, nodes: result.nodes,
      possiblePlans: options.reduce((n, o) => n * (o.filter((x) => x.feasible).length + 1), 1),
      cost: Math.round(chosenOutcome.cost), greedyCost: Math.round(greedyOutcome.cost),
      objective: { deadlinesMissed: chosenOutcome.deadlines, valueLost: chosenOutcome.value, cost: chosenOutcome.cost },
      greedyObjective: { deadlinesMissed: greedyOutcome.deadlines, valueLost: greedyOutcome.value, cost: greedyOutcome.cost },
      strategy: this.strategy,
    };
    const pid = `P${++this.seq}`;
    const changes: Change[] = drafts.map((d, i) => {
      const id = `${pid}-${i + 1}`;
      const { key, run, check, alts, edges, covers, carryOn, ...rest } = d as typeof d & { carryOn?: boolean };
      this.actions.set(id, { run, check, issue: key, alts, edges, covers, carryOn });
      this.markHandled(key);
      return { ...rest, id, verifies: covers, status: "pending" };
    });
    const proposal: Proposal = {
      id: pid,
      label: `PLAN ${String.fromCharCode(66 + this.letter++)}`,
      createdT: this.sim.t,
      solveMs: Math.round((performance.now() - t0) * 10) / 10,
      triggers: [...new Set(causes.length ? causes : triggers.filter((x) => x !== "periodic check"))],
      issues: issues.filter((x) => x.draftIdx.length).map((x, i) => {
        this.markHandled(x.key);
        const { draftIdx, story, ...rest } = x;
        const s = story ? { ...story, steps: story.steps.map(({ d, ...st }) => ({ ...st, changeId: d !== undefined ? changes[d]?.id : undefined })) } : undefined;
        return { ...rest, story: s, id: `${pid}-I${i + 1}`, changeIds: draftIdx.map((d) => changes[d].id) };
      }),
      changes,
      search,
    };
    this.proposals.push(proposal);
    this.proposalConstraintRevision = this.constraintRevision;
    this.version++;
    this.sim.emit("SHEPHERD", "warn", "plan", `New plan: ${proposal.issues.map((x) => x.problem).join(" ")} (${qualityLabel}; ${search.possiblePlans} possible plans, ${proposal.solveMs} ms)`);
    return proposal;
  }

  private nearestRelay(at: LonLat) {
    let best: { id: string; d: number } | null = null;
    for (const v of this.sim.relays()) {
      const d = haversineM(v.state.pos, at);
      if (!best || d < best.d) best = { id: v.spec.id, d };
    }
    return best;
  }

  private noSolution(key: string, text: string) {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.sim.emit("SHEPHERD", "warn", "plan", text);
  }

  // ================================================================== options
  private deliveryOptions(task: Task, busy: Set<string>, selected?: Set<string>): Option[] {
    const dest = this.sim.site(task.to!);
    const destName = this.sim.siteName(task.to!);
    const out: Option[] = [];
    const p = task.priority;
    // Large fleets: route and cost only the CANDIDATES nearest eligible rovers (straight-line distance via the
    // loading point); the rest can't beat them by more than a detour and are summarised on the card.
    const origin0 = this.sim.origin(task);
    const lowerBoundM = (r: VehicleState) => carries(r.payload, task.cargo) ? haversineM(r.pos, dest) : haversineM(r.pos, origin0) + haversineM(origin0, dest);
    // Energy it needs at the very least: straight lines (shorter than any road) there and back home, unloaded, plus the
    // reserve. Below that no route can work, so such rovers must not take one of the CANDIDATES slots.
    const surelyShort = (r: VehicleState) => {
      const pf = this.sim.profile(r.id);
      const home = this.sim.home(this.sim.vehicle(r.id)!);
      return r.energy < energyForMetres(pf, lowerBoundM(r) + haversineM(dest, home), 0) + RESERVE;
    };
    const eligible = this.sim.vehicles.filter((v) => {
      const r = v.report;
      return (!selected || selected.has(r.id)) && v.spec.capabilities.includes("cargo") && !isAir(r.type) && !this.unusable(r.id) && !busy.has(r.id) && !this.excluded(r.id)
        && !r.faults.includes("battery") && !r.faults.includes("motor") && !["stranded", "lost-link", "rtb"].includes(r.status)
        && !cannotCarry(this.sim.profile(r.id), task.cargo) && !surelyShort(r);
    }).map((v) => v.report).sort((a, b) => lowerBoundM(a) - lowerBoundM(b));
    const considered = new Set(eligible.slice(0, CANDIDATES).map((r) => r.id));
    if (task.assignee) considered.add(task.assignee);
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (selected && !selected.has(r.id)) continue;
      if (!v.spec.capabilities.includes("cargo") || isAir(r.type)) continue;
      if (eligible.some((x) => x.id === r.id) && !considered.has(r.id)) {
        out.push({ vehicle: r.id, feasible: false, cost: Infinity, value: "—", note: `farther away than the ${CANDIDATES} nearest candidates`, run: () => {}, hidden: true });
        continue;
      }
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      const no = (note: string, value = "—"): Option => ({ vehicle: r.id, feasible: false, cost: Infinity, value, note, run: () => {} });
      const off = this.unusable(r.id);
      if (off) { out.push(no(off)); continue; }
      if (busy.has(r.id)) { out.push(no("already used in this plan")); continue; }
      if (this.excluded(r.id)) { out.push(no("you excluded it")); continue; }
      if (r.faults.includes("battery")) { out.push(no("battery fault")); continue; }
      if (r.faults.includes("motor")) { out.push(no("drive failure")); continue; }
      if (["stranded", "lost-link", "rtb"].includes(r.status)) { out.push(no(r.status)); continue; }
      const preempt = own && own.id !== task.id && own.status === "assigned" ? own : undefined;
      if (preempt && preempt.priority - p < 2) {
        // too important to interrupt; maybe it can take this one right AFTER (planning a little ahead)
        const after = this.afterCurrent(v, task, preempt);
        out.push(after ?? no(`busy with ${preempt.label} (P${preempt.priority})`));
        continue;
      }
      const pfv = this.sim.profile(r.id);
      const unfit = cannotCarry(pfv, task.cargo);
      if (unfit) { out.push(no(unfit)); continue; }
      // already has enough of this cargo on board (kind AND quantity); otherwise it loads at the task's origin
      const hasCargo = carries(r.payload, task.cargo);
      const origin = this.sim.origin(task);
      const atFsp = haversineM(r.pos, origin) < 400;
      const plan = this.routePlan(r.pos, dest, hasCargo || atFsp, p <= 2, origin);
      if (!plan) { out.push(no("no road route")); continue; }
      // Times and energy for this vehicle: its cruise speed and load (empty or current cargo to base, task cargo after).
      const pf = this.sim.profile(r.id), curKg = r.payload?.kg ?? 0, taskKg = task.cargo?.kg ?? 0;
      const legA = plan.legA ? this.routeStats(pf, plan.legA, curKg) : null;
      const legB = this.routeStats(pf, plan.legB, hasCargo ? curKg : taskKg);
      const conditions = [...new Set([...(legA?.notes ?? []), ...legB.notes])];
      const firstS = legA?.etaS ?? 0;
      const driveS = firstS + legB.etaS;
      const etaS = driveS + (hasCargo ? 0 : 60) + 120; // completion includes unloading
      const back = this.backRoute(dest, pf);
      if (!back) { out.push(no("no road back to base")); continue; }
      const backM = back.lengthM;
      const after = r.energy - (legA?.energy ?? 0) - legB.energy - this.routeStats(pf, back, 0).energy;
      if (after < RESERVE) { out.push(no(`battery ${pct(r.energy)} too low for ${km(plan.lengthM + backM)}`, `ETA ${mins(etaS)}`)); continue; }
      const arrive = this.sim.t + etaS;
      const lateS = task.deadline !== undefined ? Math.max(0, arrive - task.deadline) : 0;
      const breakdown = parts([
        ["Travel time", (etaS / 60) * (TIME_W[p] ?? 1)],
        ["Lateness", (lateS / 60) * (LATE_W[p] ?? 3)],
        ["Drops another task", preempt ? (UNSERVED[preempt.priority] ?? 1500) * 0.8 : 0],
        ["Low battery margin", after < 0.1 ? 30 : 0],
      ]);
      const cost = breakdown.reduce((n, x) => n + x.value, 0);
      const load = hasCargo ? null : firstS;
      const timeline: Phase[] = load === null
        ? [{ label: `→ ${destName}`, kind: "drive", startS: 0, endS: etaS - 120 }]
        : [
            ...(load > 0 ? [{ label: "→ FSP", kind: "drive" as const, startS: 0, endS: load }] : []),
            { label: "load", kind: "load", startS: load, endS: load + 60 },
            { label: `→ ${destName}`, kind: "drive", startS: load + 60, endS: etaS - 120 },
          ];
      timeline.push({ label: "unload", kind: "unload", startS: etaS - 120, endS: etaS });
      const sc = this.sim.scouted(plan.path);
      const why = atFsp ? `ready at the FSP with ${pct(r.energy)} battery` : hasCargo ? `already carrying ${task.cargo?.kind}` : preempt ? `dropping ${preempt.label}` : `free, ${km(haversineM(r.pos, this.sim.fsp))} from the FSP`;
      const timing = task.deadline !== undefined
        ? lateS > 0 ? `${mins(lateS)} late` : `${mins(task.deadline - arrive)} before the deadline`
        : `in ${mins(etaS)}`;
      const takeover = task.createdT === 0 && task.assignee && task.assignee !== r.id ? task.assignee : null;
      const routeWord = plan.avoided ? "a route that avoids the one you flagged" : sc.fraction >= 0.6 ? `the fastest scouted route (${pct(sc.fraction)} scouted)` : `the fastest route (${km(plan.lengthM)})`;
      const phrase = `${r.id}, ${why}, ${takeover ? `takes over ${takeover}'s ${task.cargo?.kg} kg of ${task.cargo?.kind}` : `delivers it`} via ${routeWord}, arriving ${this.clock(arrive)} (${timing})`
        + (plan.avoided && plan.unconstrainedS !== undefined ? `; avoiding the flagged route costs +${mins(plan.etaS - plan.unconstrainedS)}` : "")
        + (preempt ? `; its own task (${preempt.label}) goes back to the queue` : "");
      out.push({
        vehicle: r.id, feasible: true, cost, phrase, path: plan.path, scoutedFraction: sc.fraction, edges: plan.edges, etaS, breakdown,
        drops: preempt ? `its own ${preempt.cargo?.kind ?? ""} delivery`.replace("  ", " ") : undefined,
        dropsPriority: oneOff(preempt) ? preempt!.priority : undefined,
        plain: (hasCargo ? `already has the ${cargoWord(task.cargo?.kind)} on board and drives it to ${plainSite(destName)}`
          : atFsp ? `loads the ${task.cargo?.kg} kg of ${cargoWord(task.cargo?.kind)} at base and drives it to ${plainSite(destName)}`
          : `drives back to base, loads the ${cargoWord(task.cargo?.kind)} and takes it to ${plainSite(destName)}`)
          + (conditions.length ? ` (slower: ${conditions.join(", ")})` : "")
          + (preempt ? `; its own load (the ${preempt.cargo?.kind} for ${plainSite(this.sim.siteName(preempt.to!))}) waits for another vehicle` : ""),
        value: `arrives ${this.clock(arrive)}`,
        note: `${km(plan.lengthM)} · ${pct(sc.fraction)} scouted · ${pct(after)} battery after${preempt ? ` · drops ${preempt.label}` : ""}`,
        run: () => this.sim.cmdDeliver(r.id, task.id, plan.factor),
        runCarryOn: () => this.sim.cmdDeliver(r.id, task.id, plan.factor, true),
        draft: {
          kind: "assign", vehicle: r.id, task: task.id,
          title: `${r.id} delivers ${task.cargo?.kg} kg ${task.cargo?.kind} to ${destName}`,
          summary: phrase + ".",
          reasons: [
            { label: "Task", value: `P${p} · ${task.label}`, tone: p === 1 ? "crit" : undefined },
            { label: "Why this vehicle", value: why, tone: "ok" },
            { label: "Arrival", value: `${this.clock(arrive)} (${mins(etaS)}) · ${timing}`, tone: lateS > 0 ? "crit" : "ok" },
            { label: "Route", value: `${km(plan.lengthM)} · ${pct(sc.fraction)} scouted${Number.isFinite(sc.ageS) ? `, last pass ${mins(sc.ageS)} ago` : ""}`, tone: sc.fraction >= 0.6 ? "ok" : "warn" },
            ...(conditions.length ? [{ label: "Conditions", value: `slower on this route: ${conditions.join(", ")}`, tone: "warn" as const }] : []),
            ...(plan.avoided && plan.unconstrainedS !== undefined ? [{ label: "Extra time from your route choice", value: `+${mins(plan.etaS - plan.unconstrainedS)} vs. the flagged route`, tone: "warn" as const }] : []),
            { label: "Battery after round trip", value: pct(after), tone: after > 0.15 ? "ok" : "warn" },
          ],
          alternatives: [],
          ifRejected: task.deadline !== undefined ? `Nobody delivers it; ${destName} misses ${this.clock(task.deadline)}.` : "The task stays in the queue.",
          path: plan.path, etaS, timeline, cost, breakdown,
          deadlineS: task.deadline !== undefined ? task.deadline - this.sim.t : undefined,
          before: preempt || r.status === "moving" ? this.sim.currentPath(r.id) : undefined,
        },
      });
    }
    return out;
  }

  /** A* route to a destination, via the FSP to load if needed; P1/P2 prefer recently scouted roads. */
  private routePlan(from: LonLat, dest: LonLat, direct: boolean, preferScouted: boolean, origin: LonLat = this.sim.fsp) {
    const fresh = (e: number) => this.sim.t - this.sim.lastSeen(this.sim.roads.edgeMid(e)) <= SCOUT_FRESH_S;
    const base = this.edgeFactor;
    const scoutedFactor = this.scoutedFactor ??= (e: number) => base(e) * (fresh(e) ? 1 : 1.6);
    const leg = (f: (e: number) => number) => {
      const a = direct ? null : this.rt(from, origin, f);
      const b = this.rt(direct ? from : origin, dest, f);
      if (!b || (!direct && !a)) return null;
      return { path: [...(a?.path ?? []), ...b.path], lengthM: (a?.lengthM ?? 0) + b.lengthM, etaS: (a?.etaS ?? 0) + b.etaS, firstS: a?.etaS ?? 0, firstM: a?.lengthM ?? 0, edges: [...(a?.edges ?? []), ...b.edges], factor: f, legA: a, legB: b };
    };
    const fastest = leg(base);
    if (!fastest) return null;
    const unconstrained = this.avoidEdges.size ? leg(this.anyRoad) : null;
    const avoided = !!unconstrained && unconstrained.edges.some((e) => this.avoidEdges.has(e));
    if (preferScouted) {
      const sc = leg(scoutedFactor);
      if (sc && sc.etaS <= fastest.etaS * 1.25 && this.sim.scouted(sc.path).fraction > this.sim.scouted(fastest.path).fraction + 0.1) {
        return { ...sc, avoided, unconstrainedS: unconstrained?.etaS };
      }
    }
    return { ...fastest, avoided, unconstrainedS: unconstrained?.etaS };
  }

  private relayOptions(at: LonLat, covers: string[], busy: Set<string>): Option[] {
    const out: Option[] = [];
    // Every aircraft is evaluated (straight-line flights, no routing: cheap even at 200 vehicles). Only taking the
    // nearest few missed charged relays waiting at base when the nearest drones were all too low to stay on station.
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (!v.spec.capabilities.includes("relay") || !isAir(r.type)) continue;
      const no = (note: string, value = "—"): Option => ({ vehicle: r.id, feasible: false, cost: Infinity, value, note, run: () => {} });
      const off = this.unusable(r.id);
      if (off) { out.push(no(off)); continue; }
      if (busy.has(r.id)) { out.push(no("already used in this plan")); continue; }
      if (this.excluded(r.id)) { out.push(no("you excluded it")); continue; }
      if (r.faults.includes("radio") || r.faults.includes("motor")) { out.push(no(r.faults.includes("radio") ? "radio failure" : "motor failure")); continue; }
      if (r.status === "rtb" || r.status === "down" || (r.status === "landed" && r.energy < 0.9)) {
        out.push(no(r.status === "landed" ? "battery swap in progress" : r.status === "rtb" ? "returning to base" : r.status));
        continue;
      }
      const onRelay = v.mode.kind === "orbit" && v.mode.relay;
      // Never pull a relay off the units it is keeping in contact: that just moves the problem.
      if (onRelay || (v.mode.kind === "goto" && v.mode.label === "relay")) { out.push(no("already relaying for other units")); continue; }
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      const transitM = haversineM(r.pos, at);
      const pf = this.sim.profile(r.id);
      // known wind at the relay point: grounds the aircraft above its limit, otherwise speeds it up or slows it down
      const wx = weatherAt(this.sim.known, at), air = airEffect(pf, wx, bearingDeg(r.pos, at));
      if (air.grounded) { out.push(no(`grounded: wind ${Math.round(wx.windKmh)} km/h over its ${pf.maxWindKmh} km/h limit`)); continue; }
      const transitS = (transitM / 1000 / air.groundKmh) * 3600;
      const rate = energyForMinutes(pf, 1) * air.energyFactor;
      const onStation = (r.energy - (transitS / 60) * rate - this.sim.bingo(r, at)) / rate;
      const fspLink = 1 - (haversineM(at, this.sim.fsp) / (pf.radioRangeM * 0.85)) ** 2;
      if (onStation < MIN_ON_STATION_MIN) { out.push(no(`could stay only ${Math.max(0, Math.round(onStation))} min`, `${mins(transitS)} away`)); continue; }
      if (fspLink < 0.15) { out.push(no("relay point out of FSP radio range")); continue; }
      const breakdown = parts([
        ["Time to station", (transitS / 60) * 8],
        ["Short time on station", onStation < 40 ? 60 : 0],
        ["Drops another task", own && own.priority <= 2 ? 200 : own ? 40 : 0],
      ]);
      const cost = breakdown.reduce((n, x) => n + x.value, 0);
      const leaving = onRelay ? "leaves its current relay post" : own ? `stops "${own.label}"` : r.status === "landed" ? "takes off from the FSP" : "is free";
      out.push({
        vehicle: r.id, feasible: true, cost, breakdown, etaS: transitS, path: [r.pos, at], stayMin: Math.round(onStation),
        drops: own ? (own.type === "recon" ? "its scouting job" : "its current job") : undefined,
        dropsPriority: oneOff(own) ? own!.priority : undefined,
        plain: `${r.status === "landed" ? "takes off from base and" : own ? "stops its scouting job and" : ""} flies above them to pass their radio messages along (a flying "relay")`.trim(),
        value: `on station in ${mins(transitS)}`,
        note: `${km(transitM)} · can stay ~${Math.round(onStation)} min · ${leaving}`,
        phrase: `${r.id} ${leaving.replace(/^is free$/, "is free and")} flies ${km(transitM)} (${mins(transitS)}) to orbit over them as a radio relay, within ${km(pf.relayRangeM * JAM_GROUND)} of each; it can stay ~${Math.round(onStation)} min before returning to swap batteries`,
        run: () => this.sim.cmdRelay(r.id, at, 300, `Keep radio link for ${list(covers)}`),
        draft: {
          kind: "relay", vehicle: r.id,
          title: `${r.id} becomes a radio relay for ${list(covers)}`,
          summary: `Fly to their last known positions and orbit as a relay.`,
          reasons: [
            { label: "Restores link to", value: list(covers), tone: "crit" },
            { label: "On station", value: `in ${mins(transitS)} (${km(transitM)} at ${pf.cruiseKmh} km/h)`, tone: "ok" },
            { label: "Can stay", value: `~${Math.round(onStation)} min, then back to the FSP`, tone: onStation > 40 ? "ok" : "warn" },
            { label: "What it gives up", value: leaving, tone: own ? "warn" : "ok" },
          ],
          alternatives: [],
          ifRejected: `${list(covers)} stay out of contact and keep holding; their deliveries stall.`,
          at, radiusM: 300, etaS: transitS, cost, breakdown, path: [r.pos, at],
          timeline: [
            { label: r.status === "landed" ? "take off → station" : "→ station", kind: "fly", startS: 0, endS: transitS },
            { label: "relay orbit", kind: "orbit", startS: transitS, endS: transitS + onStation * 60 },
          ],
          before: this.sim.currentPath(r.id),
        },
      });
    }
    return out;
  }

  /**
   * A rover busy with a delivery takes this task NEXT: it finishes and unloads, drives empty to the loading point,
   * then delivers. Only offered if it frees up within 45 min and has the battery for both jobs and the way home.
   */
  private afterCurrent(v: Simulation["vehicles"][number], task: Task, current: Task): Option | null {
    const r = v.report, pf = v.profile, p = task.priority;
    if (v.queued || r.availableAt === undefined || !current.to || r.availableAt - this.sim.t > 45 * 60) return null;
    if (cannotCarry(pf, task.cargo)) return null;
    const freeS = r.availableAt - this.sim.t;
    const from = this.sim.site(current.to), origin = this.sim.origin(task), dest = this.sim.site(task.to!);
    const a = this.rt(from, origin), b = this.rt(origin, dest), back = this.backRoute(dest, pf);
    if (!a || !b || !back) return null;
    const la = this.routeStats(pf, a, 0), lb = this.routeStats(pf, b, task.cargo?.kg ?? 0), lback = this.routeStats(pf, back, 0);
    const energyAtFree = r.energy - energyForMetres(pf, r.remainingM ?? 0, r.payload?.kg ?? 0);
    const after = energyAtFree - la.energy - lb.energy - lback.energy;
    if (after < RESERVE) return null;
    const etaS = freeS + la.etaS + 60 + lb.etaS + 120;
    const arrive = this.sim.t + etaS;
    const lateS = task.deadline !== undefined ? Math.max(0, arrive - task.deadline) : 0;
    const breakdown = parts([
      ["Travel time", (etaS / 60) * (TIME_W[p] ?? 1)],
      ["Lateness", (lateS / 60) * (LATE_W[p] ?? 3)],
      ["Low battery margin", after < 0.1 ? 30 : 0],
    ]);
    const cost = breakdown.reduce((n, x) => n + x.value, 0);
    const destName = this.sim.siteName(task.to!);
    const timing = task.deadline !== undefined ? (lateS > 0 ? `${mins(lateS)} late` : `${mins(task.deadline - arrive)} before the deadline`) : `in ${mins(etaS)}`;
    const plain = `finishes its ${current.cargo?.kind ?? "current"} delivery first (free at ${this.local(r.availableAt)}), then loads the ${cargoWord(task.cargo?.kind)} and takes it to ${plainSite(destName)}`;
    const path = [...a.path, ...b.path];
    return {
      vehicle: r.id, feasible: true, cost, breakdown, etaS, path, edges: [...a.edges, ...b.edges],
      plain, value: `arrives ${this.clock(arrive)} (after its current job)`,
      note: `free at ${this.clock(r.availableAt)} · then ${km(a.lengthM + b.lengthM)} · ${pct(after)} battery after`,
      phrase: `${r.id} finishes ${current.label.toLowerCase()} first, then takes it, arriving ${this.clock(arrive)} (${timing})`,
      run: () => this.sim.cmdQueueDeliver(r.id, task.id, this.edgeFactor),
      check: () => (this.sim.queuedTask(r.id) ? "already has a next job" : this.stillAble(r.id)),
      draft: {
        kind: "assign", vehicle: r.id, task: task.id,
        title: `${r.id} delivers ${task.cargo?.kg} kg ${task.cargo?.kind} to ${destName} after its current job`,
        summary: `${plain}.`,
        reasons: [
          { label: "Task", value: `P${p} · ${task.label}`, tone: p === 1 ? "crit" : undefined },
          { label: "Why this vehicle", value: `free at ${this.clock(r.availableAt)} at ${this.sim.siteName(current.to)}, close to the job`, tone: "ok" },
          { label: "Arrival", value: `${this.clock(arrive)} (${mins(etaS)}) · ${timing}`, tone: lateS > 0 ? "crit" : "ok" },
          { label: "Battery after both jobs", value: pct(after), tone: after > 0.15 ? "ok" : "warn" },
        ],
        alternatives: [],
        ifRejected: task.deadline !== undefined ? `Nobody delivers it; ${destName} misses ${this.clock(task.deadline)}.` : "The task stays in the queue.",
        path, etaS,
        deadlineS: task.deadline !== undefined ? task.deadline - this.sim.t : undefined,
        timeline: [
          { label: `finish ${current.cargo?.kind ?? "job"}`, kind: "wait", startS: 0, endS: freeS },
          { label: "→ load", kind: "drive", startS: freeS, endS: freeS + la.etaS },
          { label: "load", kind: "load", startS: freeS + la.etaS, endS: freeS + la.etaS + 60 },
          { label: `→ ${destName}`, kind: "drive", startS: freeS + la.etaS + 60, endS: etaS - 120 },
          { label: "unload", kind: "unload", startS: etaS - 120, endS: etaS },
        ],
      },
    };
  }

  /** Search: which aircraft can reach the area and sweep it (transit + lawnmower sweep), with battery to get home. */
  private searchOptions(task: Task, busy: Set<string>): Option[] {
    const out: Option[] = [];
    const area = task.area!;
    const p = task.priority;
    const capable = (v: Simulation["vehicles"][number]) => isAir(v.report.type) && v.profile.sensorSwathM > 0
      && (v.spec.capabilities.includes("search") || v.spec.capabilities.includes("recon.eo_ir"));
    const wx = weatherAt(this.sim.known, area.center);
    for (const v of this.sim.vehicles) {
      if (!capable(v)) continue;
      const r = v.report;
      const no = (note: string, value = "—"): Option => ({ vehicle: r.id, feasible: false, cost: Infinity, value, note, run: () => {} });
      const off = this.unusable(r.id);
      if (off) { out.push(no(off)); continue; }
      if (busy.has(r.id)) { out.push(no("already used in this plan")); continue; }
      if (this.excluded(r.id)) { out.push(no("you excluded it")); continue; }
      if (r.faults.includes("sensor") || r.faults.includes("motor")) { out.push(no(r.faults.includes("sensor") ? "camera failure" : "motor failure")); continue; }
      if (r.status === "rtb" || r.status === "down" || (r.status === "landed" && r.energy < 0.9)) { out.push(no(r.status === "landed" ? "battery swap in progress" : r.status === "rtb" ? "returning to base" : r.status)); continue; }
      if (v.mode.kind === "orbit" && v.mode.relay) { out.push(no("already relaying for other units")); continue; }
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      if (own && own.type === "search") { out.push(no("already searching")); continue; }
      const pf = v.profile;
      const air = airEffect(pf, wx, bearingDeg(r.pos, area.center));
      if (air.grounded) { out.push(no(`grounded: wind ${Math.round(wx.windKmh)} km/h over its ${pf.maxWindKmh} km/h limit`)); continue; }
      // known fog narrows the footprint: more sweep lines, longer search
      const swath = Math.max(100, pf.sensorSwathM * (wx.fog ? 0.35 : 1) * 0.8);
      const pattern = lawnmower(area.center, area.radiusM, swath);
      const transitS = (haversineM(r.pos, area.center) / 1000 / air.groundKmh) * 3600;
      const sweepS = (pathLength(pattern) / 1000 / pf.cruiseKmh) * 3600;
      const etaS = transitS + sweepS;
      const need = energyForMinutes(pf, etaS / 60) * air.energyFactor + this.sim.bingo(r, area.center);
      if (r.energy < need) { out.push(no(`battery ${pct(r.energy)} short of the ${pct(need)} needed`, `${mins(etaS)} total`)); continue; }
      const lateS = task.deadline !== undefined ? Math.max(0, this.sim.t + etaS - task.deadline) : 0;
      const breakdown = parts([
        ["Travel time", (etaS / 60) * (TIME_W[p] ?? 1)],
        ["Lateness", (lateS / 60) * (LATE_W[p] ?? 3)],
        ["Drops another task", own && own.priority <= 2 ? 200 : own ? 40 : 0],
      ]);
      const cost = breakdown.reduce((n, x) => n + x.value, 0);
      const leaving = r.status === "landed" ? "takes off from base and" : own ? `stops "${own.label}" and` : "";
      out.push({
        vehicle: r.id, feasible: true, cost, breakdown, etaS, path: [r.pos, ...pattern],
        drops: own ? (own.type === "recon" ? "its scouting job" : "its current job") : undefined, dropsPriority: oneOff(own) ? own!.priority : undefined,
        plain: `${leaving} flies there and sweeps the area in a lawnmower pattern (about ${mins(sweepS)} over the area)`.trim(),
        value: `area searched ${this.clock(this.sim.t + etaS)}`,
        note: `${km(haversineM(r.pos, area.center))} away · ${mins(sweepS)} sweep${wx.fog ? " (fog: narrow footprint)" : ""}`,
        phrase: `${r.id} ${leaving} flies ${km(haversineM(r.pos, area.center))} (${mins(transitS)}) and sweeps the ${km(area.radiusM * 2)}-wide area in ${mins(sweepS)}`.replace("  ", " "),
        run: () => this.sim.cmdSearch(r.id, task.id),
        draft: {
          kind: "search", vehicle: r.id, task: task.id,
          title: `${r.id} searches: ${task.label}`,
          summary: `Fly to the area and sweep it until ${Math.round(SEARCH_DONE * 100)} % has been seen.`,
          reasons: [
            { label: "Task", value: `P${p} · ${task.label}`, tone: p === 1 ? "crit" : undefined },
            { label: "Over the area", value: `in ${mins(transitS)} (${km(haversineM(r.pos, area.center))})`, tone: "ok" },
            { label: "Sweep", value: `${pattern.length / 2} passes, ${mins(sweepS)}${wx.fog ? " · fog narrows the camera footprint" : ""}`, tone: wx.fog ? "warn" : "ok" },
            { label: "Done", value: `${this.clock(this.sim.t + etaS)}${task.deadline !== undefined ? (lateS > 0 ? ` · ${mins(lateS)} late` : ` · ${mins(task.deadline - this.sim.t - etaS)} before the deadline`) : ""}`, tone: lateS > 0 ? "crit" : "ok" },
            { label: "What it gives up", value: own ? `pauses "${own.label}"` : "nothing (free)", tone: own ? "warn" : "ok" },
          ],
          alternatives: [],
          ifRejected: `Nobody searches the area${task.deadline !== undefined ? `; the deadline ${this.clock(task.deadline)} is missed` : ""}.`,
          path: [r.pos, ...pattern], etaS,
          deadlineS: task.deadline !== undefined ? task.deadline - this.sim.t : undefined,
          timeline: [
            { label: "→ area", kind: "fly", startS: 0, endS: transitS },
            { label: "sweep", kind: "scan", startS: transitS, endS: etaS },
          ],
          before: this.sim.currentPath(r.id),
        },
      });
    }
    return out;
  }

  /** P1/P2 delivery on a poorly scouted route: add a recon aircraft flying it ahead. */
  /**
   * Radio coverage along a delivery route. Ground vehicles stop and hold when they lose contact (lost-link
   * doctrine), so a route that runs beyond the FSP's radio range (and any relay already up) stalls. Find that
   * stretch and send an aircraft to hold a relay post over it as part of the same decision. Returns the step, or
   * only a description of the uncovered stretch when no aircraft is free (the card then warns about the stops).
   */
  private relayEscort(need: Extract<Need, { kind: "deliver" }>, opt: Option, busy: Set<string>, drafts: (Draft & { key: string; run: () => void; check: () => string | null; alts: Map<string, () => void> })[]): { idx?: number; text: string } | null {
    if (!opt.path || opt.path.length < 2) return null;
    const pf = this.sim.profile(opt.vehicle);
    const q = (d: number, range: number) => 1 - (d / range) ** 2;
    // relays up (or on their way), and until when they can stay before flying home to swap batteries
    const stayUntil = (v: Simulation["vehicles"][number], post: LonLat) => {
      const r = v.report, vp = this.sim.profile(r.id);
      const rate = energyForMinutes(vp, 1) * airEffect(vp, weatherAt(this.sim.known, post), 0).energyFactor;
      return this.sim.t + Math.max(0, (r.energy - this.sim.bingo(r, post)) / rate) * 60;
    };
    const relayPosts: { at: LonLat; range: number; untilT: number }[] = [
      ...this.sim.relays().map((v) => ({ at: v.state.pos, range: v.profile.relayRangeM, untilT: stayUntil(v, v.state.pos) })),
      ...this.sim.vehicles.filter((v) => v.mode.kind === "goto" && v.mode.label === "relay").map((v) => { const at = (v.mode as { target: LonLat }).target; return { at, range: v.profile.relayRangeM, untilT: stayUntil(v, at) }; }),
    ];
    // a point is in contact if the FSP reaches it, or a relay that will still be on station when the rover gets there
    const covered = (p: LonLat, t: number) => {
      const jam = this.sim.jamFactor(p, false);
      return q(haversineM(p, this.sim.fsp), pf.radioRangeM * jam) >= COVER_Q
        || relayPosts.some((r) => r.untilT >= t && q(haversineM(p, r.at), r.range * jam) >= COVER_Q);
    };
    // sample the route every ~500 m, with the time the rover passes each point (proportional along the route)
    const pts: LonLat[] = [];
    for (let i = 0; i < opt.path.length; i++) if (!pts.length || haversineM(pts.at(-1)!, opt.path[i]) > 500 || i === opt.path.length - 1) pts.push([opt.path[i][0], opt.path[i][1]]);
    const eta = opt.etaS ?? 0;
    const out = pts.filter((p, i) => !covered(p, this.sim.t + (eta * i) / Math.max(1, pts.length - 1)));
    if (!out.length) return null;
    const lengthM = out.length * 500;
    const text = `about ${km(lengthM)} out of radio range`;
    // post: over the middle of the uncovered stretch, pulled toward the FSP until the relay itself keeps its link
    let at = centroid(out);
    const relayRadio = PROFILE_DEFAULTS["uav.multirotor"].radioRangeM * 0.85;
    for (let k = 0; k < 10 && haversineM(at, this.sim.fsp) > relayRadio * 0.9; k++) at = [at[0] + (this.sim.fsp[0] - at[0]) * 0.15, at[1] + (this.sim.fsp[1] - at[1]) * 0.15];
    busy.add(opt.vehicle);
    const best = keepBest(this.relayOptions(at, [opt.vehicle], busy), CANDIDATES).filter((x) => x.feasible).sort((a, b) => a.cost - b.cost)[0];
    if (!best?.draft) return { text };
    busy.add(best.vehicle);
    const to = this.sim.siteName(need.task.to!);
    drafts.push({
      ...best.draft,
      key: `escort:${need.task.id}:${this.seq}`, task: undefined, verifies: [opt.vehicle],
      title: `${best.vehicle} keeps ${opt.vehicle} in radio contact on the way to ${to}`,
      summary: `${best.vehicle} holds a relay post where ${opt.vehicle}'s route leaves radio range (${text}), so it does not stop and wait.`,
      reasons: [
        { label: "Route out of radio range", value: text, tone: "warn" },
        ...(best.draft.reasons ?? []).filter((r) => r.label !== "Restores link to"),
      ],
      ifRejected: `${opt.vehicle} stops whenever it loses contact on the way to ${to} and waits for a relay; the delivery is late.`,
      run: () => this.sim.cmdRelay(best.vehicle, at, 300, `Keep ${opt.vehicle} in radio contact on the way to ${to}`),
      check: () => this.stillAble(best.vehicle),
      alts: new Map(),
    });
    return { idx: drafts.length - 1, text };
  }

  private reconStep(need: Extract<Need, { kind: "deliver" }>, opt: Option, busy: Set<string>, drafts: (Draft & { key: string; run: () => void; check: () => string | null; alts: Map<string, () => void> })[]): number | null {
    if (need.task.priority > 2 || !opt.path || (opt.scoutedFraction ?? 1) >= 0.6) return null;
    busy.add(opt.vehicle);
    let best: { r: VehicleState; transitS: number; own?: Task } | null = null;
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (!v.spec.capabilities.includes("recon.eo_ir") || this.unusable(r.id) || busy.has(r.id) || this.excluded(r.id) || r.faults.length) continue;
      if (r.status === "rtb" || r.status === "down" || (r.status === "landed" && r.energy < 0.9) || (v.mode.kind === "orbit" && v.mode.relay)) continue;
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      if (own && own.priority <= 2) continue;
      if (r.energy - this.sim.bingo(r, opt.path[Math.floor(opt.path.length / 2)]) < 0.2) continue;
      const transitS = (haversineM(r.pos, opt.path[0]) / 1000 / this.sim.profile(r.id).cruiseKmh) * 3600;
      if (airEffect(this.sim.profile(r.id), weatherAt(this.sim.known, opt.path[0]), 0).grounded) continue; // wind above its limit
      if (!best || transitS < best.transitS) best = { r, transitS, own };
    }
    if (!best) return null;
    const { r, transitS, own } = best;
    const path = opt.path;
    busy.add(r.id);
    drafts.push({
      key: `recon:${need.task.id}:${this.seq}`, kind: "recon", vehicle: r.id, task: need.task.id,
      title: `${r.id} scouts the route ahead of ${opt.vehicle}`,
      summary: `${r.id} flies the route ahead of ${opt.vehicle} to check it (only ${pct(opt.scoutedFraction ?? 0)} scouted in the last 30 min)${own ? `, pausing "${own.label}"` : ""}.`,
      reasons: [
        { label: "Route scouted", value: `${pct(opt.scoutedFraction ?? 0)} in the last 30 min`, tone: "warn" },
        { label: "Over the route", value: `in ${mins(transitS)}, ahead of ${opt.vehicle}`, tone: "ok" },
        { label: "What it gives up", value: own ? `pauses "${own.label}"` : "nothing (free)", tone: own ? "warn" : "ok" },
      ],
      alternatives: [],
      ifRejected: `${opt.vehicle} drives a route nobody has checked recently.`,
      path, etaS: transitS,
      before: this.sim.currentPath(r.id),
      timeline: [
        { label: "→ route", kind: "fly", startS: 0, endS: transitS },
        { label: "scan route", kind: "scan", startS: transitS, endS: transitS + (pathLength(path) / 1000 / this.sim.profile(r.id).cruiseKmh) * 3600 },
      ],
      run: () => this.sim.cmdRecon(r.id, path, `Scout ahead of ${opt.vehicle}`),
      check: () => this.stillAble(r.id),
      alts: new Map(),
    });
    return drafts.length - 1;
  }

  // ================================================================== decisions
  private find(proposalId: string, changeId: string) {
    const p = this.proposals.find((x) => x.id === proposalId);
    return { p, c: p?.changes.find((x) => x.id === changeId) };
  }

  private freshOption(c: Change, vehicle = c.vehicle): Option | undefined {
    if (c.kind === "assign") {
      const task = this.sim.tasks.get(c.task!);
      if (!task || task.status === "done" || task.status === "failed") return undefined;
      return this.deliveryOptions(task, new Set()).find((o) => o.vehicle === vehicle && o.feasible);
    }
    if (c.kind === "relay" && c.at) return this.relayOptions(c.at, this.actions.get(c.id)?.covers ?? [], new Set()).find((o) => o.vehicle === vehicle && o.feasible);
    return undefined;
  }

  private approvalProblem(c: Change, alternative?: string): string | null {
    const vehicle = alternative ?? c.vehicle;
    if (alternative && this.proposals.some((p) => p.changes.some((other) => other.id !== c.id && other.status === "pending" && other.vehicle === vehicle))) return "reserved by another pending step";
    if (c.kind === "assign" || c.kind === "relay") return this.freshOption(c, vehicle) ? null : "no longer feasible with current data and constraints";
    if (c.kind !== "recovery" && !this.sim.vehicle(vehicle)?.report.contact) return "no radio contact";
    return this.actions.get(c.id)?.check() ?? null;
  }

  private preflight(steps: Change[]): boolean {
    const bad = steps.map((c) => ({ c, why: this.approvalProblem(c) })).find((x) => x.why);
    if (!bad) return true;
    this.sim.emit("SHEPHERD", "warn", "plan", `Nothing executed: ${bad.c.vehicle} ${bad.why}. Re-planning.`);
    for (const c of steps) { c.status = "superseded"; const a = this.actions.get(c.id); if (a) this.handled.delete(a.issue); }
    this.run(["approval preflight failed"]);
    this.version++;
    return false;
  }

  decide(proposalId: string, changeId: string, action: "approve" | "reject", override?: "avoid-route" | "block-route" | "exclude-vehicle", alternative?: string, replan = true, by: "operator" | "shepherd" = "operator") {
    this.routeCache.clear(); this.scoutedFactor = undefined;
    const { c } = this.find(proposalId, changeId);
    const a = this.actions.get(changeId);
    if (!c || !a || c.status !== "pending") return;
    if (action === "approve") {
      const fresh = c.kind === "assign" || c.kind === "relay" ? this.freshOption(c, alternative ?? c.vehicle) : undefined;
      // the step was planned for a route out of radio range: the fresh command keeps the pre-approved carry-on
      const run = (fresh && a.carryOn && !alternative ? fresh.runCarryOn : undefined) ?? fresh?.run ?? (alternative ? a.alts.get(alternative) : a.run);
      if (!run) return;
      const why = this.approvalProblem(c, alternative);
      if (why) {
        this.sim.emit("SHEPHERD", "warn", "plan", `Not executed, plan out of date: ${c.title} (${alternative ?? c.vehicle} ${why}). Re-planning.`);
        this.validate();
        this.run([`${alternative ?? c.vehicle} ${why}`]);
        this.version++;
        return;
      }
      run();
      if (fresh?.draft) Object.assign(c, fresh.draft);
      c.status = "approved";
      c.execution = { state: "approved", updatedT: this.sim.t };
      c.decidedT = this.sim.t;
      if (alternative) { c.title = `${c.title} (changed by you to ${alternative})`; c.vehicle = alternative; }
      c.decidedBy = by;
      if (by === "shepherd") this.sim.emit("SHEPHERD", "info", "decision", `AUTO (${this.authority === "auto" ? "auto + report" : "routine"}): ${c.title}`);
      else this.sim.emit("OPERATOR", "info", "decision", `APPROVED${alternative ? ` with ${alternative} instead` : ""}: ${c.title}`);
    } else {
      c.status = override ? "overridden" : "rejected";
      c.decidedT = this.sim.t;
      if ((override === "avoid-route" || override === "block-route") && c.path) {
        const edges = a.edges ?? [];
        for (const e of edges) this.avoidEdges.add(e);
        if (override === "block-route") for (const e of edges) this.blockedEdges.add(e);
        const id = `C${++this.constraintSeq}`;
        this.constraintEdges.set(id, edges);
        this.constraints.push({ id, kind: override, label: `${override === "block-route" ? "Never use" : "Avoid if possible"} ${c.vehicle}'s suggested route`, createdT: this.sim.t, path: c.path });
        if (c.task) this.overriddenTasks.add(c.task);
      } else if (override === "exclude-vehicle") {
        this.constraints.push({ id: `C${++this.constraintSeq}`, kind: "exclude-vehicle", label: `Do not use ${c.vehicle}`, createdT: this.sim.t, vehicle: c.vehicle });
      }
      this.sim.emit("OPERATOR", override ? "warn" : "info", "decision",
        override ? `OVERRIDE (${override === "avoid-route" ? "route preference" : override === "block-route" ? "route prohibited" : `don't use ${c.vehicle}`}): ${c.title}` : `REJECTED: ${c.title}`);
      if (override) {
        this.constraintRevision++;
        this.handled.delete(a.issue);
        if (replan) this.run([`your override on ${c.vehicle}`]);
      }
    }
    // The operator has seen the problem in its current state: don't raise it again unless it changes.
    if (this.handled.has(a.issue)) this.markHandled(a.issue);
    this.version++;
  }

  /**
   * Drop undecided proposals whose steps can no longer be carried out (a vehicle ran flat,
   * broke down, lost contact...). Their problems are re-planned from the current state.
   */
  private validate(): string[] {
    const out: string[] = [];
    for (const p of this.proposals) {
      const pending = p.changes.filter((c) => c.status === "pending");
      const bad = pending.map((c) => ({ c, why: this.actions.get(c.id)?.check() ?? null })).find((x) => x.why);
      if (!bad) continue;
      for (const c of pending) { c.status = "superseded"; const a = this.actions.get(c.id); if (a) this.handled.delete(a.issue); }
      for (const i of p.issues) this.handled.delete(i.key);
      const reason = `${bad.c.vehicle} ${bad.why}`;
      this.sim.emit("SHEPHERD", "warn", "plan", `A waiting plan is out of date (${reason}): re-planning`);
      out.push(reason);
      this.version++;
    }
    return out;
  }

  /** Approve or reject a whole solution. Overrides apply to its main delivery/relay step. */
  decideIssue(proposalId: string, issueId: string, action: "approve" | "reject", override?: "avoid-route" | "block-route" | "exclude-vehicle", by: "operator" | "shepherd" = "operator") {
    const p = this.proposals.find((x) => x.id === proposalId);
    const issue = p?.issues.find((x) => x.id === issueId);
    if (!p || !issue) return;
    const steps = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)!).filter((c) => c?.status === "pending");
    if (action === "approve") {
      if (!this.preflight(steps)) return;
      for (const c of [...steps].sort((a, b) => Number(b.kind === "rtb" || b.kind === "recovery") - Number(a.kind === "rtb" || a.kind === "recovery"))) this.decide(p.id, c.id, "approve", undefined, undefined, true, by);
      return;
    }
    const main = override ? steps.find((c) => c.kind === "assign" || c.kind === "relay") ?? steps[0] : undefined;
    for (const c of steps) if (c !== main) this.decide(p.id, c.id, "reject", undefined, undefined, false);
    if (main) this.decide(p.id, main.id, "reject", override);
  }

  approveAll(proposalId: string) {
    const p = this.proposals.find((x) => x.id === proposalId);
    if (!p) return;
    if (!this.preflight(p.changes.filter((c) => c.status === "pending"))) return;
    for (const i of p.issues) this.decideIssue(p.id, i.id, "approve");
  }

  removeConstraint(id: string) {
    const c = this.constraints.find((x) => x.id === id);
    if (!c) return;
    this.constraints = this.constraints.filter((x) => x.id !== id);
    if (c.kind === "avoid-route" || c.kind === "block-route") {
      this.constraintEdges.delete(id);
      this.avoidEdges = new Set([...this.constraintEdges.values()].flat());
      this.blockedEdges = new Set(this.constraints.filter((x) => x.kind === "block-route").flatMap((x) => this.constraintEdges.get(x.id) ?? []));
    }
    this.sim.emit("OPERATOR", "info", "decision", `Constraint lifted: ${c.label}`);
    this.version++;
    this.constraintRevision++;
    this.unsolved.clear();
    for (const task of this.sim.tasks.values()) if (task.status === "pending") this.handled.delete(`task:${task.id}`);
    this.run(["constraint lifted"]);
  }

  /** How an approved step is going, from the vehicle's and task's current state. */
  private progressOf(c: Change): Change["progress"] {
    const v = this.sim.vehicle(c.vehicle);
    if (!v) return undefined;
    if (c.execution?.state === "interrupted") return { state: "interrupted", text: c.execution.detail ?? "Interrupted by a newer order" };
    if (c.execution?.state === "completed" && c.kind !== "relay" && c.progress?.state === "done") return c.progress;
    if (c.execution?.state === "failed") return { state: "failed", text: c.execution.detail ?? "Command rejected" };
    if (c.execution?.state === "sent") return { state: "unknown", text: "Waiting for command receipt" };
    const r = v.report;
    if (c.execution?.state === "unknown" && !(r.contact && c.kind === "assign" && this.sim.tasks.get(c.task!)?.status === "done")) return { state: "unknown", text: c.execution.detail ?? "Command receipt is unknown" };
    if (!r.contact && (c.kind !== "recovery" || v.recoveryAt === undefined)) return { state: "unknown", text: "No telemetry: execution cannot be verified" };
    const task = c.task ? this.sim.tasks.get(c.task) : undefined;
    if (v.destroyed) return { state: "failed", text: "Vehicle destroyed" };
    switch (c.kind) {
      case "assign":
        if (task && task.status !== "done" && v.queued === task.id && r.taskId !== task.id) return { state: "underway", text: `Queued: starts after its current delivery (free ${r.availableAt !== undefined ? `at ${this.local(r.availableAt)}` : "soon"})` };
        if (task?.status === "done") return { state: "done", text: `Delivered at ${this.local(task.doneT ?? this.sim.t)}` };
        if (task && task.assignee !== c.vehicle) return { state: "failed", text: `${c.vehicle} had to drop it${task.note ? ` (${task.note.replace(`${c.vehicle} `, "")})` : ""}; SHEPHERD re-plans` };
        if (v.depleted) return { state: "failed", text: "Ran out of power" };
        return { state: "underway", text: v.mode.kind === "dwell" ? (v.mode.action === "load" ? "Loading at base" : "Unloading") : "On the way" };
      case "rtb":
        if (v.depleted) return { state: "failed", text: "Ran out of power before reaching base" };
        if (this.sim.atFsp(v) && v.mode.kind !== "drive" && v.mode.kind !== "goto") return { state: "done", text: r.faults.includes("battery") ? "Back at base · battery being replaced" : "Back at base" };
        return { state: "underway", text: "Driving back to base" };
      case "relay":
        if (v.mode.kind === "orbit" && v.mode.relay) {
          const covers = c.verifies ?? this.actions.get(c.id)?.covers ?? [];
          return covers.length && covers.every((id) => this.sim.vehicle(id)?.report.contact)
            ? { state: "done", text: "In position; supported contacts verified" }
            : { state: "underway", text: "In position; waiting to verify supported contacts" };
        }
        if (v.mode.kind === "goto" && v.mode.label === "relay") return { state: "underway", text: "Flying to position" };
        return { state: "failed", text: r.status === "rtb" ? "Had to return to base (battery)" : "Left the relay position" };
      case "search": {
        const task = c.task ? this.sim.tasks.get(c.task) : undefined;
        if (task?.status === "done") return { state: "done", text: `Area searched (${Math.round((task.coverage ?? 1) * 100)} % seen)` };
        if (task && task.assignee !== c.vehicle) return { state: "failed", text: `${c.vehicle} had to stop the search${task.note ? ` (${task.note.replace(`${c.vehicle} `, "")})` : ""}` };
        if (v.mode.kind === "goto" && v.mode.label === "search") return { state: "underway", text: "Flying to the area" };
        if (v.mode.kind === "waypoints") return { state: "underway", text: `Sweeping: ${Math.round((task?.coverage ?? 0) * 100)} % seen` };
        return { state: "failed", text: r.status === "rtb" ? "Had to return to base" : "Stopped searching" };
      }
      case "recon":
        if (v.mode.kind === "goto" && v.mode.label === "recon") return { state: "underway", text: "Flying to the route" };
        if (v.mode.kind === "waypoints") return { state: "underway", text: "Scouting the route" };
        return { state: "done", text: "Route scouted" };
      case "recovery":
        if (v.recoveryAt !== undefined) return { state: "underway", text: `Crew on the way, ready at ${this.local(v.recoveryAt)}` };
        if (!v.depleted) return { state: "done", text: "Back in service" };
        return { state: "failed", text: "Not recovered" };
    }
  }

  /** Changes whenever any approved step's progress changes (so the UI gets fresh state). */
  progressKey(): string {
    let k = "";
    for (const p of this.proposals) for (const c of p.changes) if (c.status === "approved") {
      const pr = this.progressOf(c);
      k += `${c.id}:${pr?.state}:${pr?.text}|`;
    }
    return k;
  }

  state(): PlanState {
    // The newest approved order for each vehicle: older steps for it are finished business.
    const latest = new Map<string, Change>();
    for (const p of this.proposals) for (const c of p.changes) if (c.status === "approved") {
      const cur = latest.get(c.vehicle);
      if (!cur || (c.decidedT ?? 0) >= (cur.decidedT ?? 0)) latest.set(c.vehicle, c);
    }
    for (const p of this.proposals) for (const c of p.changes) if (c.status === "approved") {
      const achieved = c.achievedT !== undefined || c.execution?.state === "completed";
      if (latest.get(c.vehicle) !== c) {
        // A newer order replaced this one: freeze it instead of tracking the vehicle's new job.
        if (!achieved && c.progress?.state !== "failed" && c.progress?.state !== "interrupted") c.progress = { state: "done", text: `Replaced by a newer order for ${c.vehicle}` };
        continue;
      }
      const now = this.progressOf(c);
      // Once achieved, a step stays achieved: later trouble is a new problem (MONITOR + a new plan), not a reopened decision.
      c.progress = achieved && now ? { state: "done", text: now.state === "done" ? now.text : c.kind === "relay" ? relayAfter(now.text) : (c.progress?.text ?? now.text) } : now;
      if (c.progress?.state === "done" && c.achievedT === undefined) c.achievedT = this.sim.t;
      if (c.progress?.state === "done" && (c.execution?.state === "confirmed" || c.execution?.state === "unknown")) c.execution = { state: "completed", updatedT: this.sim.t };
    }
    // Keep everything the operator decided (to re-read later); drop proposals that were only ever replaced.
    const kept = this.proposals.filter((p) => p.changes.some((c) => c.status !== "superseded"));
    return {
      environment: this.sim.known,
      authority: this.authority,
      tasks: [...this.sim.tasks.values()],
      proposals: kept.slice(-30),
      constraints: this.constraints,
      zones: this.sim.zones,
      nextScriptT: this.sim.nextScriptT(),
    };
  }
}

// ==================================================================== search
/** Ranked cost: compared component by component (lexicographic). A plain number is a one-component vector. */
export type Vec = number[];
const vecOf = (x: number | Vec): Vec => (typeof x === "number" ? [x] : x);
const add = (a: Vec, b: Vec): Vec => a.map((v, k) => v + (b[k] ?? 0));
/** a < b by the first component that differs (tiny tolerance so float noise doesn't decide) */
export function lexLess(a: Vec, b: Vec): boolean {
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const x = a[k] ?? 0, y = b[k] ?? 0;
    if (Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))) return x < y;
  }
  return false;
}
const lexMin = (a: Vec, b: Vec) => (lexLess(b, a) ? b : a);

/**
 * Exact assignment: choose at most one option per need, each vehicle at most once, minimising the RANKED total
 * cost (an unserved need costs `unserved[i]`). Costs are vectors compared lexicographically, e.g.
 * [primary deadlines missed, value lost, cost]; sums of vectors keep that order, so the bound stays valid.
 * Depth-first branch and bound: needs are ordered most-constrained first, options best first, and a branch is
 * cut when its cost plus an optimistic bound for the remaining needs cannot beat the best complete plan.
 */
export function branchAndBound(options: Option[][], unserved: (number | Vec)[], maxNodes = Infinity) {
  const n = options.length;
  const U = unserved.map(vecOf);
  const V = (o: Option) => o.vec ?? [o.cost];
  const dim = Math.max(1, ...U.map((u) => u.length), ...options.flat().map((o) => V(o).length));
  const zero: Vec = new Array(dim).fill(0);
  const order = [...Array(n).keys()].sort((a, b) => feasibleCount(options[a]) - feasibleCount(options[b]) || (lexLess(U[a], U[b]) ? 1 : lexLess(U[b], U[a]) ? -1 : 0));
  const sorted = order.map((i) => options[i].map((o, j) => ({ o, j })).filter((x) => x.o.feasible).sort((a, b) => (lexLess(V(a.o), V(b.o)) ? -1 : lexLess(V(b.o), V(a.o)) ? 1 : 0)));
  // optimistic remaining cost: each need's best choice, ignoring vehicle conflicts
  const lb = order.map((i, k) => (sorted[k][0] ? lexMin(U[i], V(sorted[k][0].o)) : U[i]));
  const suffix: Vec[] = new Array(n + 1).fill(zero);
  for (let k = n - 1; k >= 0; k--) suffix[k] = add(suffix[k + 1], lb[k]);

  let best: Vec | null = null;
  let bestChoice: number[] = new Array(n).fill(-1);
  const choice: number[] = new Array(n).fill(-1);
  const used = new Set<string>();
  let nodes = 0, plans = 0;

  let aborted = false;
  const dfs = (k: number, cost: Vec) => {
    if (aborted) return;
    if (++nodes > maxNodes) { aborted = true; return; }
    if (best && !lexLess(add(cost, suffix[k]), best)) return;
    if (k === n) {
      plans++;
      best = cost;
      bestChoice = [...choice];
      return;
    }
    const i = order[k];
    for (const { o, j } of sorted[k]) {
      if (used.has(o.vehicle)) continue;
      used.add(o.vehicle);
      choice[i] = j;
      dfs(k + 1, add(cost, V(o)));
      used.delete(o.vehicle);
    }
    choice[i] = -1;
    dfs(k + 1, add(cost, U[i]));
  };
  dfs(0, zero);
  const costVec: Vec = best ?? zero;
  return { choice: bestChoice, costVec, cost: costVec[costVec.length - 1], nodes, plans, aborted };
}

/**
 * Exact assignment for large problems: the Hungarian algorithm (Kuhn 1955; Munkres 1957), O(n²·m).
 * Rows are needs, columns are vehicles plus one "leave unserved" column per need. The ranked cost vectors are
 * turned into one number with weights so large that a higher-ranked component always dominates the lower ones,
 * which keeps the lexicographic optimum. Used when branch and bound would explore too many plans.
 */
export function hungarianChoice(options: Option[][], unserved: (number | Vec)[]) {
  const n = options.length;
  const U = unserved.map(vecOf);
  const V = (o: Option) => o.vec ?? [o.cost];
  const dim = Math.max(1, ...U.map((u) => u.length));
  // bound of each component over a whole plan, to build dominating weights
  const bound = new Array(dim).fill(0);
  for (let i = 0; i < n; i++) for (let k = 0; k < dim; k++) {
    let m = U[i][k] ?? 0;
    for (const o of options[i]) if (o.feasible) m = Math.max(m, V(o)[k] ?? 0);
    bound[k] += Math.abs(m);
  }
  // one unit of a component outweighs the largest possible total of all lower-ranked components
  const W = new Array(dim).fill(1);
  for (let k = dim - 2; k >= 0; k--) { let lower = 0; for (let j = k + 1; j < dim; j++) lower += W[j] * bound[j]; W[k] = 1 + lower; }
  const scal = (v: Vec) => v.reduce((acc, x, k) => acc + W[k] * x, 0);
  const vehicles = [...new Set(options.flat().filter((o) => o.feasible).map((o) => o.vehicle))];
  const m = vehicles.length + n;
  const big = Math.max(1, ...U.map(scal)) * 1e3;
  // a[i][j]: 1-based for the classic implementation
  const a: number[][] = [new Array(m + 1).fill(0)];
  for (let i = 0; i < n; i++) {
    const row = new Array(m + 1).fill(big);
    for (const o of options[i]) if (o.feasible) { const j = vehicles.indexOf(o.vehicle) + 1; row[j] = Math.min(row[j], scal(V(o))); }
    row[vehicles.length + 1 + i] = scal(U[i]);
    a.push(row);
  }
  const uu = new Array(n + 1).fill(0), vv = new Array(m + 1).fill(0), p = new Array(m + 1).fill(0), way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(Infinity), used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) if (!used[j]) {
        const cur = a[i0][j] - uu[i0] - vv[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) if (used[j]) { uu[p[j]] += delta; vv[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const choice = new Array(n).fill(-1);
  for (let j = 1; j <= vehicles.length; j++) if (p[j]) {
    const i = p[j] - 1, veh = vehicles[j - 1];
    const best = options[i].map((o, k) => ({ o, k })).filter((x) => x.o.feasible && x.o.vehicle === veh)
      .sort((x, y) => scal(V(x.o)) - scal(V(y.o)))[0];
    if (best && scal(V(best.o)) < big) choice[i] = best.k;
  }
  let costVec: Vec = new Array(dim).fill(0);
  choice.forEach((j, i) => { costVec = add(costVec, j >= 0 ? V(options[i][j]) : U[i]); });
  return { choice, costVec, cost: costVec[costVec.length - 1] };
}

/** The obvious baseline: most valuable need first, best free vehicle for it (same ranked costs). */
export function greedyChoice(options: Option[][], unserved: (number | Vec)[]) {
  const U = unserved.map(vecOf);
  const V = (o: Option) => o.vec ?? [o.cost];
  const order = [...options.keys()].sort((a, b) => (lexLess(U[b], U[a]) ? -1 : lexLess(U[a], U[b]) ? 1 : 0));
  const used = new Set<string>();
  const choice = new Array(options.length).fill(-1);
  let total: Vec = new Array(Math.max(1, ...U.map((u) => u.length))).fill(0);
  for (const i of order) {
    const best = options[i].map((o, j) => ({ o, j })).filter((x) => x.o.feasible && !used.has(x.o.vehicle))
      .sort((a, b) => (lexLess(V(a.o), V(b.o)) ? -1 : lexLess(V(b.o), V(a.o)) ? 1 : 0))[0];
    if (best && lexLess(V(best.o), U[i])) { used.add(best.o.vehicle); choice[i] = best.j; total = add(total, V(best.o)); } else total = add(total, U[i]);
  }
  return { choice, costVec: total };
}

/**
 * A simple dispatcher's rule, for comparison: highest priority first, the vehicle that gets there soonest,
 * ignoring the cost model entirely.
 */
export function priorityRuleChoice(options: Option[][], priority: number[]) {
  const order = [...options.keys()].sort((a, b) => priority[a] - priority[b]);
  const used = new Set<string>();
  const choice = new Array(options.length).fill(-1);
  for (const i of order) {
    const best = options[i].map((o, j) => ({ o, j })).filter((x) => x.o.feasible && !used.has(x.o.vehicle))
      .sort((a, b) => (a.o.etaS ?? Infinity) - (b.o.etaS ?? Infinity))[0];
    if (best) { used.add(best.o.vehicle); choice[i] = best.j; }
  }
  return { choice };
}

const feasibleCount = (os: Option[]) => os.filter((o) => o.feasible).length;

const toAlt = (x: Option, chosen: Option, whatIf?: string): Alternative => ({
  ...(whatIf ? { whatIf } : {}),
  vehicle: x.vehicle,
  value: x.value,
  note: x.feasible ? `${x.note} · plan cost +${Math.round(x.cost - chosen.cost)}` : x.note,
  feasible: x.feasible,
  ...(x.feasible ? { path: x.path, etaS: x.etaS, cost: x.cost, breakdown: x.breakdown } : {}),
});

/** What a relay that already restored contact is doing now (it stays a completed step). */
function relayAfter(text: string): string {
  if (/waiting to verify/.test(text)) return "Relaying · a supported unit is out of contact again (see MONITOR)";
  if (/battery/.test(text)) return "Relay ended: returned to base for a battery swap";
  if (/Left/.test(text)) return "Relay ended";
  return text;
}

/** One sentence: why the chosen vehicle beats the runner-up. */
function whyNot(o: Option, y: Option, yBusy?: string): string {
  const tie = Math.abs(y.cost - o.cost) < 2;
  if (yBusy) return `${o.vehicle} rather than ${y.vehicle}: ${y.vehicle} ${tie ? "would do as well, but it" : ""} is needed for ${yBusy} in this plan.`.replace("  ", " ");
  if (tie) return `${o.vehicle} and ${y.vehicle} are equally good here (plan cost ${Math.round(o.cost)}); either works.`;
  const get = (x: Option, l: string) => x.breakdown?.find((b) => b.label === l)?.value ?? 0;
  const labels = [...new Set([...(o.breakdown ?? []), ...(y.breakdown ?? [])].map((b) => b.label))];
  const biggest = labels.map((l) => ({ l, d: get(y, l) - get(o, l) })).sort((a, b) => b.d - a.d)[0];
  const dt = y.etaS !== undefined && o.etaS !== undefined ? y.etaS - o.etaS : 0;
  const reason = !biggest || biggest.d <= 0 ? "better for the plan as a whole"
    : biggest.l === "Drops another task" ? `${y.vehicle} would have to drop its own task`
    : biggest.l === "Lateness" ? `${y.vehicle} would arrive after the deadline`
    : biggest.l === "Low battery margin" ? `${y.vehicle} would come back with almost no battery`
    : biggest.l === "Short time on station" ? `${y.vehicle} could not stay on station long enough`
    : dt > 0 ? `${o.vehicle} gets there ${mins(dt)} sooner`
    : "better for the plan as a whole";
  return `${o.vehicle} rather than ${y.vehicle}: ${reason} (plan cost ${Math.round(o.cost)} vs ${Math.round(y.cost)}).`;
}

/** Military abbreviations → words: "2nd Plt / 3rd Coy" → "2nd Platoon (3rd Company)". */
export const cargoWord = (k?: string) => (k === "medical" ? "medical supplies" : k ?? "cargo");

export function plainSite(name: string): string {
  const m = /^(.*) Plt \/ (.*) Coy$/.exec(name);
  if (m) return `${m[1]} Platoon (${m[2]} Company)`;
  return name.replace(/ Coy$/, " Company").replace(/^FSP .*/, "base");
}

function pathLength(p: LonLat[]): number {
  let m = 0;
  for (let i = 1; i < p.length; i++) m += haversineM(p[i - 1], p[i]);
  return m;
}

function summarize(os: Option[]): string {
  const notes = os.map((o) => `${o.vehicle} ${o.note}`);
  return notes.slice(0, 3).join("; ") + (notes.length > 3 ? ` (+${notes.length - 3} more)` : "");
}

/** For headlines: at most three names, then "and N more" (the full list stays in the details and the event log). */
function listShort(ids: string[]) {
  return ids.length <= 4 ? list(ids) : `${ids.slice(0, 3).join(", ")} and ${ids.length - 3} more`;
}

function list(ids: string[]) {
  return ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;
}

function centroid(ps: LonLat[]): LonLat {
  return [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];
}

/**
 * Split a group of units out of contact until one relay over its centre can reach every unit (`reach(group)` metres):
 * chained groups along a road can be far longer than one relay covers. Cuts at the median of the longer axis.
 */
/** Work that is actually lost when a vehicle is taken off it: a one-off job (delivery, search). A continuous job
 *  (route scouting, patrol, relay post) is only paused and picks up again, so it costs time, not value. */
const oneOff = (t?: Task) => !!t && (t.type === "deliver" || t.type === "search");

/** Keep the `n` best feasible options for the assignment search; the other feasible ones become summarised
 *  ("+N more") so the exact search stays small with large fleets. */
function keepBest(opts: Option[], n: number): Option[] {
  const feasible = opts.filter((o) => o.feasible).sort((a, b) => (lexLess(a.vec ?? [a.cost], b.vec ?? [b.cost]) ? -1 : 1));
  const drop = new Set(feasible.slice(n));
  return opts.map((o) => (drop.has(o) ? { ...o, feasible: false, cost: Infinity, note: `not among the ${n} best of ${feasible.length} able`, hidden: true } : o));
}

function splitForReach(vs: VehicleState[], reach: (vs: VehicleState[]) => number): VehicleState[][] {
  if (vs.length <= 1) return [vs];
  const c = centroid(vs.map((r) => r.pos));
  if (vs.every((r) => haversineM(r.pos, c) <= reach(vs))) return [vs];
  const spanLon = Math.max(...vs.map((r) => r.pos[0])) - Math.min(...vs.map((r) => r.pos[0]));
  const spanLat = Math.max(...vs.map((r) => r.pos[1])) - Math.min(...vs.map((r) => r.pos[1]));
  const axis = spanLon * Math.cos((c[1] * Math.PI) / 180) > spanLat ? 0 : 1;
  const sorted = [...vs].sort((a, b) => a.pos[axis] - b.pos[axis]);
  const half = Math.ceil(sorted.length / 2);
  return [...splitForReach(sorted.slice(0, half), reach), ...splitForReach(sorted.slice(half), reach)];
}

function clusters(vs: VehicleState[], m: number): VehicleState[][] {
  const out: VehicleState[][] = [];
  for (const v of vs) {
    const hit = out.filter((c) => c.some((x) => haversineM(x.pos, v.pos) <= m));
    if (!hit.length) out.push([v]);
    else {
      const merged = hit.flat().concat(v);
      for (const h of hit) out.splice(out.indexOf(h), 1);
      out.push(merged);
    }
  }
  return out;
}
