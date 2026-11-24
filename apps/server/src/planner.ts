// SHEPHERD planner: turns changes in the situation into a proposed plan the operator can
// approve, modify or override. Deterministic and explainable: every change records the
// numbers behind it, the alternatives it beat, and what happens if it is rejected.
//
// The planner only uses the operator's picture (vehicle reports), never ground truth.
import {
  haversineM, isAir,
  type Alternative, type Change, type Constraint, type LonLat, type PlanState, type Proposal, type Reason, type Task, type VehicleState,
} from "@shepherd/shared";
import { ENERGY_PER_MIN, RANGE_AIR_M, RANGE_HOP_M, SCOUT_FRESH_S, SPEED_KMH, UGV_ENERGY_PER_KM, type Simulation } from "./sim";

const RESERVE = 0.03; // UGV energy kept back on arrival
const ROAD_FACTOR = 1.35; // straight line → road distance estimate
const JAMMED_HOP_M = RANGE_HOP_M * 0.26; // relay reach to a jammed ground radio
const LOST_DEBOUNCE_S = 20; // wait for simultaneous losses before planning a relay
const MIN_ON_STATION_MIN = 20;

interface Candidate {
  vehicle: string;
  feasible: boolean;
  score: number;
  value: string;
  note: string;
  run: () => void;
  build?: () => Omit<Change, "id" | "status">;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
const mins = (s: number) => (s < 60 ? `${Math.max(0, Math.round(s))} s` : `${Math.round(s / 60)} min`);

export class Planner {
  proposals: Proposal[] = [];
  constraints: Constraint[] = [];
  version = 0;
  private actions = new Map<string, { run: () => void; issue: string; alts: Map<string, () => void>; edges?: number[]; covers?: string[] }>();
  private handled = new Set<string>();
  private avoidEdges = new Set<number>();
  private constraintEdges = new Map<string, number[]>();
  private seq = 0;
  private letter = 0;
  /** causes seen but not yet acted on (e.g. while waiting for simultaneous link losses) */
  private carry: string[] = [];

  constructor(private sim: Simulation) {}

  /** Travel-time multiplier per road edge from operator constraints. */
  edgeFactor = (e: number) => (this.avoidEdges.has(e) ? 25 : 1);

  private excluded(id: string) {
    return this.constraints.some((c) => c.kind === "exclude-vehicle" && c.vehicle === id);
  }

  private pendingVehicles(): Set<string> {
    const s = new Set<string>();
    for (const p of this.proposals) for (const c of p.changes) if (c.status === "pending") s.add(c.vehicle);
    return s;
  }

  /** Zulu clock for sim time t, e.g. "01:53Z" (military convention, matches the UI). */
  private clock(t: number) {
    const d = new Date(Date.parse(this.sim.scenario.start) + t * 1000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}Z`;
  }

  // ------------------------------------------------------------------ run
  run(triggers: string[]): Proposal | null {
    const t0 = performance.now();
    const changes: (Omit<Change, "id" | "status"> & { issue: string; run: () => void; alts: Map<string, () => void>; edges?: number[]; covers?: string[] })[] = [];
    const busy = this.pendingVehicles();
    const reassign = new Set<string>(); // tasks freed by this run's changes

    // 1. Energy: deliveries that can no longer finish and get home.
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (r.type !== "ugv.tracked" || !r.contact || !r.taskId || busy.has(r.id)) continue;
      const task = this.sim.tasks.get(r.taskId);
      if (!task || task.type !== "deliver" || task.status !== "assigned" || !task.to) continue;
      const issue = `energy:${r.id}`;
      if (this.handled.has(issue)) continue;
      const remM = r.remainingM ?? 0;
      const backM = haversineM(this.sim.site(task.to), this.sim.fsp) * ROAD_FACTOR;
      const need = ((remM + backM) / 1000) * UGV_ENERGY_PER_KM + RESERVE;
      if (r.energy >= need) continue;
      const home = this.sim.roads.route(r.pos, this.sim.fsp, this.edgeFactor);
      const homeM = home?.lengthM ?? haversineM(r.pos, this.sim.fsp) * ROAD_FACTOR;
      const arriveHome = r.energy - (homeM / 1000) * UGV_ENERGY_PER_KM;
      const reach = (r.energy / UGV_ENERGY_PER_KM) * 1000;
      const reachDest = r.energy - (remM / 1000) * UGV_ENERGY_PER_KM;
      changes.push({
        issue, kind: "rtb", vehicle: r.id, task: task.id,
        title: `${r.id} → return to FSP`,
        summary: `Battery ${pct(r.energy)} cannot complete ${task.label} and come back. Return now; the load is re-tasked.`,
        reasons: [
          { label: "Battery", value: `${pct(r.energy)}${r.faults.includes("battery") ? " · cell failure" : ""}`, tone: "crit" },
          { label: "Needed to finish + return", value: `${pct(need)} (${km(remM + backM)})`, tone: "crit" },
          { label: "Distance home", value: `${km(homeM)} → arrives with ${pct(Math.max(0, arriveHome))}`, tone: arriveHome > 0.02 ? "ok" : "warn" },
          { label: "Its task", value: `${task.label} goes back to the queue`, tone: "warn" },
        ],
        alternatives: [
          { vehicle: `${r.id} continues`, value: reachDest > 0 ? `arrives with ${pct(reachDest)}` : "strands en route", note: `then cannot return (${km(backM)} home, ${km(reach)} range)`, feasible: false },
          { vehicle: `${r.id} holds`, value: "blocks route", note: "needs recovery; load still late", feasible: false },
        ],
        ifRejected: reachDest > 0
          ? `${r.id} reaches ${task.to} with ~${pct(reachDest)} and is stranded there.`
          : `${r.id} strands about ${km(reach)} further along the route.`,
        path: home?.path, etaS: home?.etaS,
        run: () => this.sim.cmdRtb(r.id, "battery fault"),
        alts: new Map(),
      });
      busy.add(r.id);
      reassign.add(task.id);
    }

    // 2. Comms: vehicles out of contact need a relay.
    const lost = this.sim.vehicles
      .map((v) => v.report)
      .filter((r) => !r.contact && !isAir(r.type) && r.status !== "stranded" && this.sim.t - r.lastContact < 30 * 60);
    for (const cluster of clusters(lost, 9000)) {
      // Give near-simultaneous losses a moment to arrive so one relay covers them all.
      if (cluster.some((r) => this.sim.t - r.lastContact < LOST_DEBOUNCE_S)) continue;
      const ids = cluster.map((r) => r.id).sort();
      const issue = `comms:${ids.join(",")}`;
      if (this.handled.has(issue)) continue;
      // A wider loss supersedes a pending relay proposal for part of this group.
      for (const p of this.proposals) for (const c of p.changes) {
        const act = this.actions.get(c.id);
        if (c.status === "pending" && c.kind === "relay" && act?.covers?.every((x) => ids.includes(x))) {
          c.status = "superseded";
          busy.delete(c.vehicle);
          this.version++;
        }
      }
      const at = centroid(cluster.map((r) => r.pos));
      // already covered by a relay on station or on its way?
      const covered = this.sim.relays().some((v) => haversineM(v.state.pos, at) < 4000)
        || this.sim.vehicles.some((v) => v.mode.kind === "goto" && v.mode.label === "relay" && haversineM(v.mode.target, at) < 4000);
      if (covered) continue;
      const jammed = this.sim.zones.some((z) => z.active && haversineM(z.center, at) <= z.radiusM);
      const cands = this.relayCandidates(at, busy, ids);
      const best = cands.filter((c) => c.feasible).sort((a, b) => a.score - b.score)[0];
      if (!best?.build) { this.noSolution(issue, `No feasible relay for ${ids.join(", ")}: ${summarize(cands)}`); continue; }
      const built = best.build();
      changes.push({
        ...built, issue,
        reasons: [
          ...built.reasons,
          ...(jammed ? [{ label: "Jamming", value: `ground radios at ~26% range → relay within ${km(JAMMED_HOP_M)}`, tone: "warn" as const }] : []),
        ],
        alternatives: cands.filter((c) => c !== best).map(toAlt),
        run: best.run,
        alts: new Map(cands.filter((c) => c.feasible && c !== best).map((c) => [c.vehicle, c.run])),
        covers: ids,
      });
      busy.add(best.vehicle);
    }

    // 3. Unassigned deliveries, most urgent first.
    const queue = [...this.sim.tasks.values()]
      .filter((t) => t.type === "deliver" && (t.status === "pending" || reassign.has(t.id)))
      .sort((a, b) => a.priority - b.priority || (a.deadline ?? Infinity) - (b.deadline ?? Infinity));
    for (const task of queue) {
      const issue = `task:${task.id}`;
      if (this.handled.has(issue)) continue;
      const cands = this.deliveryCandidates(task, busy);
      const best = cands.filter((c) => c.feasible).sort((a, b) => a.score - b.score)[0];
      if (!best?.build) { this.noSolution(issue, `No vehicle can take ${task.label} now: ${summarize(cands)}`); continue; }
      const built = best.build();
      const edges = (built as { edges?: number[] }).edges;
      changes.push({
        ...built, issue,
        alternatives: cands.filter((c) => c !== best).map(toAlt),
        run: best.run,
        alts: new Map(cands.filter((c) => c.feasible && c !== best).map((c) => [c.vehicle, c.run])),
        edges,
      });
      busy.add(best.vehicle);

      // Urgent task on a poorly scouted route: send an aircraft ahead.
      const sc = built.path ? this.sim.scouted(built.path) : { fraction: 1, ageS: 0 };
      if (task.priority <= 2 && sc.fraction < 0.6 && built.path) {
        const recon = this.reconCandidate(built.path, busy, best.vehicle, task);
        if (recon) { changes.push({ ...recon, issue: `recon:${task.id}:${this.seq}` }); busy.add(recon.vehicle); }
      }
    }

    // Causes worth showing the operator (internal bookkeeping like "task unassigned" is noise).
    const causes = [...this.carry, ...triggers.filter((x) => x !== "periodic check" && !x.includes("unassigned"))];
    if (!changes.length) {
      this.carry = causes.slice(-6);
      return null;
    }
    this.carry = [];
    const proposal: Proposal = {
      id: `P${++this.seq}`,
      label: `PLAN ${String.fromCharCode(66 + this.letter++)}`,
      createdT: this.sim.t,
      solveMs: Math.round((performance.now() - t0) * 10) / 10,
      triggers: [...new Set(causes.length ? causes : triggers)],
      changes: changes.map((c, i) => {
        const id = `P${this.seq}-${i + 1}`;
        const { issue, run, alts, edges, covers, ...rest } = c;
        this.actions.set(id, { run, issue, alts, edges, covers });
        this.handled.add(issue);
        return { ...rest, id, status: "pending" };
      }),
    };
    this.proposals.push(proposal);
    this.version++;
    this.sim.emit("SHEPHERD", "warn", "plan", `${proposal.label} proposed: ${proposal.changes.length} change${proposal.changes.length > 1 ? "s" : ""}, solved in ${proposal.solveMs} ms`);
    return proposal;
  }

  private reported = new Set<string>();
  /** Tell the operator once when an issue has no feasible fix (it is retried as things change). */
  private noSolution(issue: string, text: string) {
    if (this.reported.has(issue)) return;
    this.reported.add(issue);
    this.sim.emit("SHEPHERD", "warn", "plan", text);
  }

  // ------------------------------------------------------------------ candidates
  private deliveryCandidates(task: Task, busy: Set<string>): Candidate[] {
    const dest = this.sim.site(task.to!);
    const out: Candidate[] = [];
    const deadline = task.deadline;
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (!v.spec.capabilities.includes("cargo") || isAir(r.type)) continue;
      const name = r.id;
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      const reject = (note: string, value = "—"): Candidate => ({ vehicle: name, feasible: false, score: Infinity, value, note, run: () => {} });
      if (!r.contact) { out.push(reject("no contact")); continue; }
      if (busy.has(name)) { out.push(reject("already in this plan")); continue; }
      if (this.excluded(name)) { out.push(reject("excluded by operator")); continue; }
      if (["stranded", "lost-link", "rtb"].includes(r.status) || r.faults.includes("battery")) { out.push(reject(r.faults.includes("battery") ? "battery fault" : r.status)); continue; }
      const preempt = own && own.id !== task.id && own.status === "assigned";
      if (preempt && own!.priority - task.priority < 2) { out.push(reject(`busy: ${own!.label} (P${own!.priority})`)); continue; }
      const hasCargo = !!r.payload && r.payload.kind === task.cargo?.kind;
      const atFsp = haversineM(r.pos, this.sim.fsp) < 400;
      const plan = this.routePlan(r.pos, dest, hasCargo || atFsp, task.priority <= 2);
      if (!plan) { out.push(reject("no road route")); continue; }
      const etaS = plan.etaS + (hasCargo ? 0 : 60);
      const backM = haversineM(dest, this.sim.fsp) * ROAD_FACTOR;
      const after = r.energy - ((plan.lengthM + backM) / 1000) * UGV_ENERGY_PER_KM;
      if (after < RESERVE) { out.push(reject(`energy ${pct(r.energy)} short for ${km(plan.lengthM + backM)}`, `ETA ${mins(etaS)}`)); continue; }
      const arrive = this.sim.t + etaS;
      const late = deadline !== undefined && arrive > deadline;
      const score = etaS + (preempt ? 1800 : 0) + (after < 0.1 ? 600 : 0) + (late ? 3600 : 0);
      // An original delivery being re-tasked: name whose load is taken over.
      const takeover = task.createdT === 0 ? task.assignee : null;
      const sc = this.sim.scouted(plan.path);
      out.push({
        vehicle: name, feasible: true, score,
        value: `ETA ${this.clock(arrive)} (${mins(etaS)})`,
        note: `${km(plan.lengthM)} · ${pct(sc.fraction)} scouted · ${pct(after)} left${preempt ? ` · drops ${own!.label}` : ""}`,
        run: () => this.sim.cmdDeliver(name, task.id, plan.factor),
        build: () => ({
          kind: "assign", vehicle: name, task: task.id,
          title: `${name} → ${task.label}`,
          summary: `${takeover ? `Takes over ${takeover}'s load` : `P${task.priority} delivery`}: ${task.cargo?.kind} ${task.cargo?.kg} kg to ${task.to}${
            plan.avoided ? ", avoiding the route you flagged" : plan.scoutedPreferred && sc.fraction >= 0.6 ? " on the fastest scouted route" : ""}.`,
          reasons: [
            { label: "Task", value: `P${task.priority} · ${task.label}${task.requester ? ` · ${task.requester}` : ""}`, tone: task.priority === 1 ? "crit" : undefined },
            { label: "Why this vehicle", value: preempt ? `drops ${own!.label} (P${own!.priority})` : atFsp ? `ready at FSP, ${pct(r.energy)} battery` : hasCargo ? `already carries ${task.cargo?.kind}` : `free, ${km(haversineM(r.pos, this.sim.fsp))} from FSP`, tone: "ok" },
            { label: "Arrival", value: `${this.clock(arrive)} (${mins(etaS)})${deadline !== undefined ? ` · ${late ? `${mins(arrive - deadline)} LATE` : `${mins(deadline - arrive)} before deadline`}` : ""}`, tone: late ? "crit" : "ok" },
            { label: "Route", value: `${km(plan.lengthM)} · ${pct(sc.fraction)} scouted${Number.isFinite(sc.ageS) ? ` (last pass ${mins(sc.ageS)} ago)` : ""}${plan.avoided ? " · avoids operator-flagged route" : ""}`, tone: sc.fraction >= 0.6 ? "ok" : "warn" },
            ...(plan.avoided && plan.unconstrainedS !== undefined
              ? [{ label: "Cost of your override", value: `+${mins(plan.etaS - plan.unconstrainedS)} vs. the flagged route`, tone: "warn" as const }]
              : []),
            { label: "Energy after round trip", value: pct(after), tone: after > 0.15 ? "ok" : "warn" },
          ],
          alternatives: [],
          ifRejected: deadline !== undefined
            ? `${task.label} stays unassigned; ${task.to} misses ${this.clock(deadline)} unless another vehicle is found.`
            : `${task.label} stays unassigned.`,
          path: plan.path, etaS,
          edges: plan.edges,
        } as Omit<Change, "id" | "status">),
      });
    }
    return out;
  }

  /** Route from a vehicle to a destination, via the FSP to load if needed; P1/P2 prefer scouted roads. */
  private routePlan(from: LonLat, dest: LonLat, direct: boolean, preferScouted: boolean) {
    const fresh = (e: number) => this.sim.t - this.sim.lastSeen(this.sim.roads.edgeMid(e)) <= SCOUT_FRESH_S;
    const base = this.edgeFactor;
    const scoutedFactor = (e: number) => base(e) * (fresh(e) ? 1 : 1.6);
    const leg = (f: (e: number) => number) => {
      const a = direct ? null : this.sim.roads.route(from, this.sim.fsp, f);
      const b = this.sim.roads.route(direct ? from : this.sim.fsp, dest, f);
      if (!b || (!direct && !a)) return null;
      return {
        path: [...(a?.path ?? []), ...b.path], lengthM: (a?.lengthM ?? 0) + b.lengthM, etaS: (a?.etaS ?? 0) + b.etaS,
        edges: [...(a?.edges ?? []), ...b.edges], factor: f,
      };
    };
    const fastest = leg(base);
    if (!fastest) return null;
    const unconstrained = this.avoidEdges.size ? leg(() => 1) : null;
    const avoided = this.avoidEdges.size > 0 && (this.sim.roads.route(direct ? from : this.sim.fsp, dest)?.edges.some((e) => this.avoidEdges.has(e)) ?? false);
    if (preferScouted) {
      const sc = leg(scoutedFactor);
      if (sc && sc.etaS <= fastest.etaS * 1.25 && this.sim.scouted(sc.path).fraction > this.sim.scouted(fastest.path).fraction + 0.1) {
        return { ...sc, scoutedPreferred: true, avoided, unconstrainedS: unconstrained?.etaS };
      }
    }
    return { ...fastest, scoutedPreferred: preferScouted, avoided, unconstrainedS: unconstrained?.etaS };
  }

  private relayCandidates(at: LonLat, busy: Set<string>, covers: string[]): Candidate[] {
    const out: Candidate[] = [];
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (!v.spec.capabilities.includes("relay") || !isAir(r.type)) continue;
      const reject = (note: string): Candidate => ({ vehicle: r.id, feasible: false, score: Infinity, value: "—", note, run: () => {} });
      if (!r.contact) { out.push(reject("no contact")); continue; }
      if (busy.has(r.id)) { out.push(reject("already in this plan")); continue; }
      if (this.excluded(r.id)) { out.push(reject("excluded by operator")); continue; }
      if (r.status === "rtb" || r.status === "down" || (r.status === "landed" && r.energy < 0.9)) {
        out.push(reject(r.status === "landed" ? "battery swap in progress" : r.status));
        continue;
      }
      const onRelay = v.mode.kind === "orbit" && v.mode.relay;
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      const transitM = haversineM(r.pos, at);
      const transitS = (transitM / 1000 / SPEED_KMH[r.type]) * 3600;
      const rate = ENERGY_PER_MIN[r.type];
      const left = r.energy - (transitS / 60) * rate - this.sim.bingo(r, at);
      const onStation = left / rate;
      const fspLink = 1 - (haversineM(at, this.sim.fsp) / (RANGE_AIR_M * 0.85)) ** 2;
      if (onStation < MIN_ON_STATION_MIN) { out.push({ ...reject(`only ${Math.max(0, Math.round(onStation))} min on station`), value: `${mins(transitS)} away` }); continue; }
      if (fspLink < 0.15) { out.push(reject("orbit out of FSP radio range")); continue; }
      const score = transitS / 60 + (onRelay ? 40 : 0) + (own && own.priority <= 2 && !onRelay ? 20 : 0) - Math.min(onStation, 60) / 10;
      out.push({
        vehicle: r.id, feasible: true, score,
        value: `on station in ${mins(transitS)}`,
        note: `${km(transitM)} · ~${Math.round(onStation)} min on station${onRelay ? " · leaves its current relay post" : own ? ` · pauses ${own.label}` : ""}`,
        run: () => this.sim.cmdRelay(r.id, at, 300, `Comms relay for ${covers.join(", ")}`),
        build: () => ({
          kind: "relay", vehicle: r.id,
          title: `${r.id} → relay for ${covers.join(", ")}`,
          summary: `Fly to the last known positions and orbit as a radio relay to restore the link.`,
          reasons: [
            { label: "Restores link to", value: `${covers.join(", ")} (no contact ${mins(this.sim.t - Math.min(...covers.map((c) => this.sim.vehicle(c)!.report.lastContact)))})`, tone: "crit" },
            { label: "On station", value: `in ${mins(transitS)} (${km(transitM)} at ${SPEED_KMH[r.type]} km/h)`, tone: "ok" },
            { label: "Endurance on station", value: `~${Math.round(onStation)} min, then bingo to FSP`, tone: onStation > 40 ? "ok" : "warn" },
            { label: "Cost", value: onRelay ? "leaves its current relay post" : own ? `pauses ${own.label} (P${own.priority})` : "none (idle)", tone: own ? "warn" : "ok" },
          ],
          alternatives: [],
          ifRejected: `${covers.join(", ")} stay out of contact, holding position; their deliveries stall.`,
          at, radiusM: 300, etaS: transitS,
        }),
      });
    }
    return out;
  }

  private reconCandidate(path: LonLat[], busy: Set<string>, ugv: string, task: Task) {
    let best: { score: number; r: VehicleState; transitS: number } | null = null;
    for (const v of this.sim.vehicles) {
      const r = v.report;
      if (!v.spec.capabilities.includes("recon.eo_ir") || !r.contact || busy.has(r.id) || this.excluded(r.id)) continue;
      if (r.status === "rtb" || r.status === "down" || (r.status === "landed" && r.energy < 0.9) || (v.mode.kind === "orbit" && v.mode.relay)) continue;
      const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
      if (own && own.priority <= 2) continue;
      const transitS = (haversineM(r.pos, path[0]) / 1000 / SPEED_KMH[r.type]) * 3600;
      if (r.energy - this.sim.bingo(r, path[Math.floor(path.length / 2)]) < 0.2) continue;
      if (!best || transitS < best.transitS) best = { score: transitS, r, transitS };
    }
    if (!best) return null;
    const r = best.r;
    const sc = this.sim.scouted(path);
    const own = r.taskId ? this.sim.tasks.get(r.taskId) : undefined;
    return {
      kind: "recon" as const, vehicle: r.id, task: task.id,
      title: `${r.id} → scout ahead of ${ugv}`,
      summary: `The route for ${task.label} is only ${pct(sc.fraction)} scouted. Fly it ahead of the convoy.`,
      reasons: [
        { label: "Route scouted", value: `${pct(sc.fraction)} in the last 30 min`, tone: "warn" as const },
        { label: "Over the route", value: `in ${mins(best.transitS)}, ahead of ${ugv}`, tone: "ok" as const },
        { label: "Cost", value: own ? `pauses ${own.label} (P${own.priority})` : "none (idle)", tone: own ? "warn" as const : "ok" as const },
      ],
      alternatives: [] as Alternative[],
      ifRejected: `${ugv} drives an unscouted route; ambush and obstacle risk is unknown.`,
      path, etaS: best.transitS,
      run: () => this.sim.cmdRecon(r.id, path, `Route recon for ${task.id}`),
      alts: new Map<string, () => void>(),
    };
  }

  // ------------------------------------------------------------------ decisions
  private find(proposalId: string, changeId: string) {
    const p = this.proposals.find((x) => x.id === proposalId);
    return { p, c: p?.changes.find((x) => x.id === changeId) };
  }

  decide(proposalId: string, changeId: string, action: "approve" | "reject", override?: "avoid-route" | "exclude-vehicle", alternative?: string) {
    const { c } = this.find(proposalId, changeId);
    const a = this.actions.get(changeId);
    if (!c || !a || c.status !== "pending") return;
    if (action === "approve") {
      const run = alternative ? a.alts.get(alternative) : a.run;
      if (!run) return;
      run();
      c.status = "approved";
      if (alternative) {
        c.title = `${c.title} (modified: ${alternative})`;
        c.vehicle = alternative;
      }
      this.sim.emit("OPERATOR", "info", "decision", `APPROVED${alternative ? ` with ${alternative} instead` : ""}: ${c.title}`);
    } else {
      c.status = override ? "overridden" : "rejected";
      if (override === "avoid-route" && c.path) {
        const edges = a.edges ?? [];
        for (const e of edges) this.avoidEdges.add(e);
        const id = `C${this.constraints.length + 1}`;
        this.constraintEdges.set(id, edges);
        this.constraints.push({ id, kind: "avoid-route", label: `Avoid ${c.vehicle}'s proposed route (under observation)`, createdT: this.sim.t, path: c.path });
      } else if (override === "exclude-vehicle") {
        this.constraints.push({ id: `C${this.constraints.length + 1}`, kind: "exclude-vehicle", label: `Do not use ${c.vehicle}`, createdT: this.sim.t, vehicle: c.vehicle });
      }
      this.sim.emit("OPERATOR", override ? "warn" : "info", "decision",
        override ? `OVERRIDE: ${override === "avoid-route" ? "route under observation, avoid it" : `do not use ${c.vehicle}`} · ${c.title}` : `REJECTED: ${c.title}`);
      if (override) {
        this.handled.delete(a.issue);
        this.run([`operator override on ${c.vehicle}`]);
      }
    }
    this.version++;
  }

  approveAll(proposalId: string) {
    const p = this.proposals.find((x) => x.id === proposalId);
    if (!p) return;
    // RTBs first, so freed tasks are not double-assigned.
    const order = [...p.changes].sort((a, b) => Number(b.kind === "rtb") - Number(a.kind === "rtb"));
    for (const c of order) if (c.status === "pending") this.decide(p.id, c.id, "approve");
  }

  removeConstraint(id: string) {
    const c = this.constraints.find((x) => x.id === id);
    if (!c) return;
    this.constraints = this.constraints.filter((x) => x.id !== id);
    if (c.kind === "avoid-route") {
      this.constraintEdges.delete(id);
      this.avoidEdges = new Set([...this.constraintEdges.values()].flat());
    }
    this.sim.emit("OPERATOR", "info", "decision", `Constraint lifted: ${c.label}`);
    this.version++;
  }

  state(): PlanState {
    return {
      tasks: [...this.sim.tasks.values()],
      proposals: this.proposals.slice(-8),
      constraints: this.constraints,
      zones: this.sim.zones,
      nextScriptT: this.sim.nextScriptT(),
    };
  }
}

const toAlt = (c: Candidate): Alternative => ({ vehicle: c.vehicle, value: c.value, note: c.note, feasible: c.feasible });

function centroid(ps: LonLat[]): LonLat {
  return [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];
}

/** Group vehicles that are within `m` metres of each other (single linkage). */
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

/** Short reason list for "no feasible option" messages. */
function summarize(cands: Candidate[]): string {
  const notes = cands.map((c) => `${c.vehicle} ${c.note}`);
  return notes.slice(0, 3).join("; ") + (notes.length > 3 ? ` (+${notes.length - 3} more)` : "");
}
