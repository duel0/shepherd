// Simulation core: kinematics, energy, comms, tasks, commands, scripted events.
// Deterministic for a given scenario. Ground truth lives in `Vehicle.state`; the operator
// (and the planner) only ever see `Vehicle.report`, the last telemetry that got through.
import {
  bearingDeg, destination, haversineM, isAir, lerp,
  type LonLat, type RoutePath, type Scenario, type ScriptEvent, type Severity, type SimEvent, type Site,
  type Injection, type Task, type TaskSpec, type VehicleSpec, type VehicleState, type Zone,
  type TruthVehicle, type ScriptItem,
  PROFILE_DEFAULTS, profileOf, loadSpeedFactor, energyForMetres, energyForMinutes, type VehicleProfile,
  defaultEnvironment, weatherAt, roadEffect, airEffect, riverKmh, sensorFactor, coldFactor, describeWeather,
  CALM_WEATHER, type Environment, type WeatherCell, type Roughness,
  carries,
} from "@shepherd/shared";
import type { Roads, Route } from "./roads";
import type { Dem } from "./dem";
import { CRUISE_MSL, updateSensors, type Prev } from "./sensors";

/**
 * Per-type defaults, kept for code that has no vehicle at hand. Planning and simulation read each
 * vehicle's own profile (`Vehicle.profile`, see packages/shared/src/profile.ts) instead.
 */
export const UGV_ENERGY_PER_KM = PROFILE_DEFAULTS["ugv.tracked"].energyPerKm;
export const ENERGY_PER_MIN: Record<string, number> = { "uav.vtol": PROFILE_DEFAULTS["uav.vtol"].energyPerMin, "uav.multirotor": PROFILE_DEFAULTS["uav.multirotor"].energyPerMin, "usv.surface": PROFILE_DEFAULTS["usv.surface"].energyPerMin };
export const SPEED_KMH: Record<string, number> = { "uav.vtol": PROFILE_DEFAULTS["uav.vtol"].cruiseKmh, "uav.multirotor": PROFILE_DEFAULTS["uav.multirotor"].cruiseKmh, "usv.surface": PROFILE_DEFAULTS["usv.surface"].cruiseKmh };
export const RANGE_GROUND_M = PROFILE_DEFAULTS["ugv.tracked"].radioRangeM; // UGV ↔ FSP
export const RANGE_HOP_M = PROFILE_DEFAULTS["uav.vtol"].relayRangeM; // UGV ↔ relay aircraft
export const RANGE_AIR_M = PROFILE_DEFAULTS["uav.vtol"].radioRangeM; // aircraft ↔ FSP
/** Range multiplier inside an active jamming zone (ground receivers suffer most). */
const JAM_GROUND = 0.22;
const JAM_AIR = 0.85;

/** Link quality below which telemetry no longer gets through; hysteresis to recover. */
export const LINK_LOST = 0.05;
const LINK_RESTORED = 0.12;
/** Aircraft turn for home at bingo energy (distance home + reserve), never below this floor. */
const UAV_RTB_AT = 0.15;
const UAV_RTB_RESERVE = 0.05;
const UNLOAD_S = 120;
const LOAD_S = 60;
/** Aircraft battery swap at the FSP; UGVs charge slowly while parked there. */
const SWAP_S = 10 * 60;
const UGV_CHARGE_PER_MIN = 0.005;

/** Recon coverage grid (~650 m cells) and how long a pass counts as fresh. */
const CELL_LON = 0.01, CELL_LAT = 0.006;
export const SCOUT_FRESH_S = 30 * 60;

type Leg = { to: LonLat; toName: string; action: "load" | "deliver" | "home" | null; edgeFactor?: (e: number) => number };

type ObservedMode = { mode: Mode; depleted: boolean; destroyed?: boolean; epoch: number; queued?: string };
export type Mode =
  | { kind: "drive"; leg: Leg; route: Route; cum: number[]; progressM: number }
  | { kind: "patrol"; a: LonLat; b: LonLat; toB: boolean }
  | { kind: "waypoints"; pts: LonLat[]; i: number; dir: 1 | -1 }
  | { kind: "orbit"; center: LonLat; radiusM: number; angle: number; relay: boolean }
  | { kind: "river"; path: LonLat[]; cum: number[]; progressM: number; forward: boolean; waterway?: string }
  | { kind: "goto"; target: LonLat; then: "land" | Mode; label: string }
  | { kind: "dwell"; untilT: number; action: "load" | "deliver" }
  | { kind: "hold" };

export interface Vehicle {
  spec: VehicleSpec;
  /** resolved planning profile: scenario overrides on top of the per-type defaults */
  profile: VehicleProfile;
  /** ground truth */
  state: VehicleState;
  mode: Mode;
  /** remaining legs after the current drive */
  legs: Leg[];
  prev: Prev;
  /** what the FSP last received (frozen while out of contact) */
  report: VehicleState;
  depleted: boolean;
  lostLink: boolean;
  lostAt: number;
  /** pre-approved lost-link behaviour for this trip: the route was planned knowing it leaves radio range, so on
   *  losing contact it keeps driving its approved route (delivers, heads home) instead of stopping to wait */
  continueOnLostLink?: boolean;
  announced: Set<string>;
  /** sim time the aircraft landed at the FSP (battery swap clock) */
  landedAt?: number;
  /** bumps whenever its health changes (fault, power-off, recovery): the planner re-examines it */
  epoch: number;
  /** destroyed: can never be recovered */
  destroyed?: boolean;
  /** next delivery, started automatically when the current one is delivered (one-slot queue) */
  queued?: string;
  queuedFactor?: (e: number) => number;
  /** external recovery crew requested; arrives at this sim time */
  recoveryAt?: number;
  /** failed battery pack being replaced at the FSP; done at this sim time */
  maintenanceAt?: number;
}

export interface ObservedFrame {
  t: number;
  /** weather, road conditions and currents as known from forecasts and reports */
  environment: Environment;
  vehicles: { spec: VehicleSpec; report: VehicleState; mode: Mode; depleted: boolean; destroyed?: boolean; epoch: number; recoveryAt?: number; queued?: string }[];
  tasks: Task[];
  zones: Zone[];
  coverage: [string, number][];
}

/** How long external crews take. */
export const RECOVERY_GROUND_S = 20 * 60;
export const RECOVERY_AIR_S = 30 * 60;
export const PACK_SWAP_S = 15 * 60;
/** Weather forecast refresh: between forecasts the operator only knows what vehicles report. */
export const FORECAST_S = 10 * 60;
/** A search is complete when this fraction of its area has been seen. */
export const SEARCH_DONE = 0.9;
/** Search coverage grid cell, metres. */
const SEARCH_CELL_M = 200;

/** Lawnmower sweep over a circle: parallel east–west lines `spacing` apart, alternating direction. */
export function lawnmower(center: LonLat, radiusM: number, spacing: number): LonLat[] {
  const mLat = 111_320, mLon = 111_320 * Math.cos((center[1] * Math.PI) / 180);
  const pts: LonLat[] = [];
  let flip = false;
  // enough lines to cover the whole diameter, spread evenly (never further apart than `spacing`)
  const lines = Math.max(1, Math.ceil((2 * radiusM) / spacing));
  const step = (2 * radiusM) / lines;
  for (let k = 0; k < lines; k++) {
    const y = -radiusM + step / 2 + k * step;
    // overshoot the edge by half a pass so the curved rim between lines is covered too
    const w = Math.sqrt(Math.max(0, radiusM * radiusM - y * y)) + step / 2;
    const a: LonLat = [center[0] - w / mLon, center[1] + y / mLat], b: LonLat = [center[0] + w / mLon, center[1] + y / mLat];
    pts.push(...(flip ? [b, a] : [a, b]));
    flip = !flip;
  }
  return pts.length ? pts : [center];
}

/** Grid cells (centres) inside a search circle. */
function searchCells(center: LonLat, radiusM: number): LonLat[] {
  const mLat = 111_320, mLon = 111_320 * Math.cos((center[1] * Math.PI) / 180);
  const out: LonLat[] = [];
  for (let x = -radiusM; x <= radiusM; x += SEARCH_CELL_M) for (let y = -radiusM; y <= radiusM; y += SEARCH_CELL_M) {
    if (x * x + y * y <= radiusM * radiusM) out.push([center[0] + x / mLon, center[1] + y / mLat]);
  }
  return out;
}

export class Simulation {
  /** Optional server grant check for deferred commands; the single-operator game has no guard. */
  queueGuard?: (vehicle: string, task: string) => boolean;
  t = 0;
  speed = 1;
  readonly sites: Map<string, Site>;
  readonly vehicles: Vehicle[] = [];
  readonly tasks = new Map<string, Task>();
  readonly zones: Zone[];
  /** ground truth: the weather, road conditions and river currents as they really are */
  environment: Environment = defaultEnvironment();
  /** what the operator and planner know: forecasts (refreshed every FORECAST_S) and reports from vehicles in contact */
  known: Environment = defaultEnvironment();
  private lastForecast = 0;
  private envSeq = 0;
  readonly events: SimEvent[] = [];
  /** reasons to re-run the planner, drained by the server after each step */
  triggers: string[] = [];
  /** bumps whenever tasks/zones change, so the server knows to re-send the plan */
  planVersion = 0;
  readonly fsp: LonLat;
  private coverage = new Map<string, number>();
  private fired = new Set<number>();
  private scriptT: number[];
  /** What the last report said about each vehicle's activity. A cheap shallow snapshot is kept every report; the
   *  callback-free deep copy that crosses the worker boundary is made only when a frame is actually built. */
  private observedModes = new Map<string, { raw: ObservedMode; clean?: ObservedMode }>();
  private knownTasks = new Map<string, Task>();

  constructor(readonly scenario: Scenario, readonly roads: Roads, private dem: Dem, private waterways: Map<string, LonLat[]> = new Map()) {
    this.sites = new Map(scenario.sites.map((s) => [s.id, s]));
    this.fsp = scenario.sites.find((x) => x.kind === "forward_support_point")!.pos;
    this.zones = scenario.zones.map((z) => ({ ...z }));
    this.scriptT = scenario.script.map((e) => this.clockToT(e.at));
    for (const spec of scenario.vehicles) this.vehicles.push(this.spawn(spec));
    this.updateLinks();
    for (const v of this.vehicles) this.report(v);
    for (const task of this.tasks.values()) this.knownTasks.set(task.id, structuredClone(task));
  }

  // ------------------------------------------------------------------ helpers
  /** "HH:MM" local clock → sim seconds since scenario start. */
  clockToT(clock: string): number {
    const start = new Date(this.scenario.start);
    const [h, m, s = "0"] = clock.split(":");
    const startLocal = Number(this.scenario.start.slice(11, 13)) * 3600 + Number(this.scenario.start.slice(14, 16)) * 60;
    void start;
    let t = Number(h) * 3600 + Number(m) * 60 + Number(s) - startLocal;
    if (t < -12 * 3600) t += 24 * 3600;
    return t;
  }

  /** Human name of a site, e.g. "2nd Coy". */
  siteName(id: string): string {
    return this.sites.get(id)?.name ?? id;
  }

  site(id: string): LonLat {
    const s = this.sites.get(id);
    if (!s) throw new Error(`unknown site ${id}`);
    return s.pos;
  }

  vehicle(id: string): Vehicle | undefined {
    return this.vehicles.find((v) => v.spec.id === id);
  }

  emit(vehicle: string, severity: Severity, code: SimEvent["code"], text: string, sourceOverride?: SimEvent["source"]) {
    const v = this.vehicle(vehicle);
    const source = sourceOverride ? sourceOverride : vehicle === "OPERATOR" ? "operator" : vehicle === "SHEPHERD" ? "assessment"
      : v && (!v.report.contact || v.state.link < LINK_LOST) && code !== "link-lost" && code !== "link-restored" ? "simulation" : "telemetry";
    this.events.push({ id: this.events.length + 1, t: Math.round(this.t), vehicle, severity, code, text, source });
  }

  private addTask(task: Task) {
    this.tasks.set(task.id, task);
    this.knownTasks.set(task.id, structuredClone(task));
    this.planVersion++;
  }

  atFsp(v: Vehicle): boolean {
    return haversineM(v.state.pos, this.fsp) < 400;
  }

  /** A vehicle's home base position (its profile's homeBase site, the FSP by default). */
  home(v: Vehicle): LonLat {
    return this.sites.get(v.profile.homeBase)?.pos ?? this.fsp;
  }

  /** Where a task's cargo is loaded: its declared origin site, else the FSP. */
  origin(task: Task): LonLat {
    return (task.from && this.sites.get(task.from)?.pos) || this.fsp;
  }

  // ------------------------------------------------------------------ spawn
  private spawn(spec: VehicleSpec): Vehicle {
    const ground = this.dem.elevation(spec.pos);
    const altMsl = CRUISE_MSL[spec.type] ?? ground;
    const state: VehicleState = {
      id: spec.id, type: spec.type, pos: spec.pos, alt: 0, altMsl, ground, vs: 0, hdg: 0, spd: 0,
      energy: spec.energy, link: 1, linkVia: "FSP", linkTo: null, status: "holding", order: "hold", payload: spec.payload,
      imu: { roll: 0, pitch: 0, yawRate: 0, ax: 0, ay: 0, az: 1 },
      gnss: { fix: "3D", sats: 14, hdop: 0.8 },
      power: { voltage: 0, current: 0, tempC: 20 },
      rssi: -50, contact: true, lastContact: 0, jammed: false, taskId: null, faults: [],
    };
    const v: Vehicle = {
      spec, profile: profileOf(spec.type, spec), state, mode: { kind: "hold" }, legs: [], prev: { hdg: 0, spd: 0, altMsl },
      report: state, depleted: false, lostLink: false, lostAt: 0, announced: new Set(), epoch: 0,
    };
    const o = spec.order;
    const id = spec.id;
    if (o.kind === "drive") {
      const taskId = `T-${id}`;
      if (spec.payload) {
        this.addTask({
          id: taskId, type: "deliver", label: `Deliver ${spec.payload.kg} kg ${spec.payload.kind} to ${this.siteName(o.to)}`, priority: 3, status: "assigned",
          assignee: id, cargo: spec.payload, from: "FSP", to: o.to, createdT: 0, completion: "Arrived at destination + 2 min unload",
        });
        state.taskId = taskId;
      }
      this.startDrive(v, { to: this.site(o.to), toName: o.to, action: spec.payload ? "deliver" : null });
      if (v.mode.kind === "drive") v.mode.progressM = Math.min(o.startKm * 1000, v.mode.cum.at(-1)!);
    } else if (o.kind === "patrol") {
      v.mode = { kind: "patrol", a: this.site(o.between[0]), b: this.site(o.between[1]), toB: true };
      state.order = `recon ${o.between[0]}↔${o.between[1]}`;
      this.addTask({
        id: `T-${id}`, type: "recon", label: `Scout route ${this.siteName(o.between[0])} ↔ ${this.siteName(o.between[1])}`, priority: 3, status: "assigned",
        assignee: id, from: o.between[0], to: o.between[1], createdT: 0, completion: "Route re-scouted at least every 30 min (continuous)",
      });
      state.taskId = `T-${id}`;
    } else if (o.kind === "river") {
      const full = this.waterways.get(o.waterway);
      if (full) {
        const path = sliceByKm(full, o.fromKm, o.toKm);
        v.mode = { kind: "river", path, cum: cumulative(path), progressM: 0, forward: true, waterway: o.waterway };
        state.order = `river patrol ${o.waterway} km ${o.fromKm}–${o.toKm}`;
        this.addTask({
          id: `T-${id}`, type: "patrol", label: `Patrol the ${cap(o.waterway)} river, km ${o.fromKm}–${o.toKm}`, priority: 3, status: "assigned",
          assignee: id, createdT: 0, completion: "Both ends of the stretch visited each cycle (continuous)",
        });
        state.taskId = `T-${id}`;
      }
    } else if (o.kind === "orbit") {
      v.mode = { kind: "orbit", center: o.at, radiusM: o.radiusM, angle: 0, relay: spec.capabilities.includes("relay") };
      state.order = "relay orbit";
      this.addTask({
        id: `T-${id}`, type: "relay", label: `Radio relay for the ${o.at[0] < 25.2 ? "western" : "eastern"} sector`, priority: 2, status: "assigned",
        assignee: id, createdT: 0, completion: "Supported units keep a link while on station (continuous)",
      });
      state.taskId = `T-${id}`;
    }
    this.place(v, 0);
    // an aircraft that starts on a hold order at the FSP is on the ground, charged and on standby
    if (o.kind === "hold" && isAir(spec.type) && this.atFsp(v)) { state.status = "landed"; state.order = "on standby at FSP"; }
    v.prev.hdg = state.hdg;
    updateSensors(state, v.prev, 0, 0, this.dem);
    return v;
  }

  // ------------------------------------------------------------------ commands (used by the planner)
  private startDrive(v: Vehicle, leg: Leg) {
    const route = this.roads.route(v.state.pos, leg.to, leg.edgeFactor);
    if (!route) { v.mode = { kind: "hold" }; return; }
    v.mode = { kind: "drive", leg, route, cum: cumulative(route.path), progressM: 0 };
    v.state.order = leg.action === "home" ? "RTB → FSP" : leg.action === "load" ? "→ FSP (load)" : `→ ${leg.toName}`;
  }

  /** UGV: return to the FSP. Aircraft: fly home and land. */
  cmdRtb(id: string, reason: string, edgeFactor?: (edge: number) => number) {
    const v = this.vehicle(id)!;
    v.legs = [];
    if (isAir(v.spec.type)) {
      v.mode = { kind: "goto", target: this.fsp, then: "land", label: "RTB" };
      v.state.order = `RTB · ${reason}`;
    } else {
      this.startDrive(v, { to: this.home(v), toName: v.profile.homeBase, action: "home", edgeFactor });
      v.state.order = `RTB · ${reason}`;
    }
    // A paused exercise must report the accepted return immediately, before its next physics tick.
    v.state.status = "rtb";
    this.unassign(id);
    this.acknowledge(id);
  }

  /** Delivery: load at the FSP if needed, then drive to the destination. */
  cmdDeliver(id: string, taskId: string, edgeFactor?: (e: number) => number, continueOnLostLink = false) {
    const v = this.vehicle(id)!;
    const task = this.tasks.get(taskId)!;
    // Taking over someone else's task: the previous carrier no longer owns it.
    if (task.assignee && task.assignee !== id) {
      const prev = this.vehicle(task.assignee);
      if (prev && prev.state.taskId === task.id) prev.state.taskId = null;
    }
    this.unassign(id);
    this.assign(task, id);
    v.continueOnLostLink = continueOnLostLink;
    const dest: Leg = { to: this.site(task.to!), toName: task.to!, action: "deliver", edgeFactor };
    const hasCargo = carries(v.state.payload, task.cargo);
    if (hasCargo) { v.legs = []; this.startDrive(v, dest); return; }
    const origin = this.origin(task);
    if (haversineM(v.state.pos, origin) < 400) {
      v.mode = { kind: "dwell", untilT: this.t + LOAD_S, action: "load" };
      v.legs = [dest];
      v.state.order = `loading ${task.cargo?.kind ?? ""}`;
    } else {
      v.legs = [dest];
      this.startDrive(v, { to: origin, toName: task.from ?? "FSP", action: "load", edgeFactor });
    }
    this.acknowledge(id);
  }

  /** Give a busy UGV its NEXT delivery: it starts automatically once the current one has been delivered. */
  cmdQueueDeliver(id: string, taskId: string, edgeFactor?: (e: number) => number) {
    const v = this.vehicle(id)!;
    const task = this.tasks.get(taskId)!;
    if (task.assignee && task.assignee !== id) {
      const prev = this.vehicle(task.assignee);
      if (prev && prev.state.taskId === task.id) prev.state.taskId = null;
    }
    task.status = "assigned";
    task.assignee = id;
    task.note = undefined;
    v.queued = taskId;
    v.queuedFactor = edgeFactor;
    this.emit(id, "info", "task", `Next job queued: ${task.label}`);
    this.planVersion++;
    this.acknowledge(id);
  }

  /** The task a vehicle has queued after its current one, if any. */
  queuedTask(id: string): string | undefined {
    return this.vehicle(id)?.queued;
  }

  /** Aircraft: fly to a search area and sweep it in a lawnmower pattern spaced by its sensor footprint. */
  cmdSearch(id: string, taskId: string) {
    const v = this.vehicle(id)!;
    const task = this.tasks.get(taskId)!;
    this.takeOff(v);
    this.unassign(id);
    this.assign(task, id);
    const area = task.area!;
    const pts = lawnmower(area.center, area.radiusM, Math.max(100, v.profile.sensorSwathM * 0.8));
    v.legs = [];
    v.mode = { kind: "goto", target: pts[0], then: { kind: "waypoints", pts, i: 0, dir: 1 }, label: "search" };
    v.state.order = `→ ${task.label}`;
    this.acknowledge(id);
  }

  /** Search coverage: cells within half the (weather-reduced) sensor footprint of a searching aircraft count as seen. */
  private searchCells = new Map<string, { cells: LonLat[]; seen: Set<number> }>();
  private sweep(v: Vehicle) {
    const s = v.state;
    const task = s.taskId ? this.tasks.get(s.taskId) : undefined;
    if (!task || task.type !== "search" || task.status !== "assigned" || !task.area || v.depleted || s.faults.includes("sensor") || s.status === "landed") return;
    let g = this.searchCells.get(task.id);
    if (!g) this.searchCells.set(task.id, (g = { cells: searchCells(task.area.center, task.area.radiusM), seen: new Set() }));
    const half = (v.profile.sensorSwathM * sensorFactor(weatherAt(this.environment, s.pos))) / 2;
    if (haversineM(s.pos, task.area.center) > task.area.radiusM + half) return;
    g.cells.forEach((c, i) => { if (!g!.seen.has(i) && haversineM(c, s.pos) <= half) g!.seen.add(i); });
    task.coverage = g.cells.length ? g.seen.size / g.cells.length : 1;
    if (task.coverage >= SEARCH_DONE) {
      task.status = "done";
      task.doneT = this.t;
      s.taskId = null;
      v.mode = { kind: "goto", target: this.home(v), then: "land", label: "RTB" };
      s.order = "RTB · search complete";
      this.emit(v.spec.id, "info", "delivered", `Search complete: ${Math.round(task.coverage * 100)} % of the area seen`);
      this.triggers.push(`task ${task.id} done`);
      this.planVersion++;
    }
  }

  /** Stop where it is (e.g. not enough energy to get home) and wait. */
  cmdHold(id: string, reason: string) {
    const v = this.vehicle(id)!;
    v.legs = [];
    v.mode = { kind: "hold" };
    v.state.spd = 0;
    v.state.order = reason;
    this.unassign(id, `${id} stopped: ${reason}`);
    this.acknowledge(id);
  }

  /** Hand a vehicle that is out of power (or about to be) to the external recovery crew. */
  cmdRecovery(id: string) {
    const v = this.vehicle(id)!;
    if (v.destroyed || v.recoveryAt !== undefined) return;
    const air = isAir(v.spec.type);
    v.recoveryAt = this.t + (air ? RECOVERY_AIR_S : RECOVERY_GROUND_S);
    if (!v.depleted) { v.legs = []; v.mode = { kind: "hold" }; v.state.spd = 0; this.unassign(id, `${id} handed to recovery`); }
    v.state.order = `awaiting recovery crew (ETA ${Math.round((v.recoveryAt - this.t) / 60)} min)`;
    if (v.report.contact) this.report(v); else v.report = { ...v.report, order: v.state.order };
    this.emit(id, "info", "task", `Recovery crew requested · ${air ? "battery swap where it landed" : "recharge on site"} in ${Math.round((v.recoveryAt - this.t) / 60)} min`);
    this.planVersion++;
  }

  /** What the vehicle is currently on its way to do (for "abandoned" trajectories in plans). */
  currentPath(id: string): { path: LonLat[]; label: string } | undefined {
    const v = this.vehicle(id);
    if (!v || v.depleted) return undefined;
    const m = v.mode, s = v.state;
    if (m.kind === "drive") {
      const i = segmentAt(m.cum, m.progressM);
      const path = [s.pos, ...m.route.path.slice(i + 1)];
      return path.length > 1 ? { path, label: `→ ${this.siteName(m.leg.toName)}` } : undefined;
    }
    if (m.kind === "goto") return { path: [s.pos, m.target], label: m.label };
    if (m.kind === "patrol") return { path: [s.pos, m.toB ? m.b : m.a], label: "patrol" };
    if (m.kind === "waypoints") return { path: [s.pos, ...m.pts.slice(m.i)], label: "route" };
    return undefined;
  }

  /** The FSP knows whether it already asked for recovery. */
  recoveryRequested(id: string): boolean {
    return this.vehicle(id)?.recoveryAt !== undefined;
  }

  isDestroyed(id: string): boolean {
    return !!this.vehicle(id)?.destroyed;
  }

  /** External crews and FSP maintenance. */
  private service(v: Vehicle) {
    const s = v.state, id = v.spec.id, air = isAir(s.type);
    if (v.recoveryAt !== undefined && this.t >= v.recoveryAt) {
      v.recoveryAt = undefined;
      v.depleted = false;
      v.epoch++;
      v.lostLink = false;
      v.announced.clear();
      s.faults = s.faults.filter((f) => f !== "battery");
      v.legs = [];
      v.mode = { kind: "hold" };
      s.spd = 0;
      if (air) {
        // The ground team swaps the battery where it came down; it then flies itself home.
        s.energy = 1;
        v.mode = { kind: "goto", target: this.fsp, then: "land", label: "RTB" };
        s.status = "rtb"; s.order = "recovered · flying back to base";
      } else {
        s.energy = Math.max(s.energy, 0.6); s.status = "holding"; s.order = "recharged by recovery crew · ready";
      }
      this.emit(id, "info", "task", air ? "Recovery team swapped its battery: flying back to base" : "Recovery crew recharged it to 60%: ready");
      this.updateLinks();
      if (s.link >= LINK_LOST) this.report(v);
      else {
        // The crew reports back on its own radio: the operator learns the vehicle is working again (state and
        // position), even though the vehicle itself is still out of radio range. Without this its last report
        // ("stranded") stayed on the picture and SHEPHERD never planned a relay for it.
        v.report = { ...v.report, status: s.status, energy: s.energy, order: `${s.order} (recovery crew report)`, faults: [...s.faults], pos: [round6(s.pos[0]), round6(s.pos[1])], lastContact: this.t };
        this.observedModes.set(id, { raw: { mode: { ...v.mode } as Mode, depleted: v.depleted, destroyed: v.destroyed, epoch: v.epoch, queued: v.queued } });
        this.emit(id, "info", "task", "Recovery crew report: working again, but still out of radio contact");
      }
      this.triggers.push(`${id} recovered`);
      this.planVersion++;
    }
    // A failed battery pack is replaced while the UGV is parked at the FSP.
    if (!air && !v.depleted && s.faults.includes("battery") && v.mode.kind === "hold" && this.atFsp(v)) {
      if (v.maintenanceAt === undefined) {
        v.maintenanceAt = this.t + PACK_SWAP_S;
        s.order = "battery pack replacement (15 min)";
        this.emit(id, "info", "task", "At the FSP: failed battery pack being replaced (15 min)");
      } else if (this.t >= v.maintenanceAt) {
        v.maintenanceAt = undefined;
        v.epoch++;
        s.faults = s.faults.filter((f) => f !== "battery");
        s.energy = 1;
        s.order = "at FSP · new battery pack · ready";
        this.emit(id, "info", "task", "Battery pack replaced: 100%, ready");
        this.triggers.push(`${id} serviced`);
        this.planVersion++;
      }
    }
  }

  /** Aircraft: fly to a point and orbit as a radio relay. */
  cmdRelay(id: string, at: LonLat, radiusM: number, taskLabel: string) {
    const v = this.vehicle(id)!;
    this.takeOff(v);
    this.unassign(id);
    const taskId = `T-RELAY-${id}-${Math.round(this.t)}`;
    this.addTask({
      id: taskId, type: "relay", label: taskLabel, priority: 2, status: "assigned", assignee: id, createdT: this.t,
      completion: "Supported units keep a link while on station (continuous)",
    });
    v.state.taskId = taskId;
    v.legs = [];
    // Fly to the near edge of the circle, then join the orbit there (no jump onto the circle).
    const entry = bearingDeg(at, v.state.pos);
    v.mode = { kind: "goto", target: destination(at, entry, radiusM), then: { kind: "orbit", center: at, radiusM, angle: entry, relay: true }, label: "relay" };
    v.state.order = "→ relay station";
    this.acknowledge(id);
  }

  /** Aircraft: scout a route back and forth. */
  cmdRecon(id: string, path: LonLat[], label: string) {
    const v = this.vehicle(id)!;
    this.takeOff(v);
    this.unassign(id);
    const taskId = `T-RECON-${id}-${Math.round(this.t)}`;
    this.addTask({
      id: taskId, type: "recon", label, priority: 2, status: "assigned", assignee: id, createdT: this.t,
      completion: "Route re-scouted at least every 30 min (continuous)",
    });
    v.state.taskId = taskId;
    v.legs = [];
    const pts = thin(path, 800);
    v.mode = { kind: "goto", target: pts[0], then: { kind: "waypoints", pts, i: 0, dir: 1 }, label: "recon" };
    v.state.order = `→ ${label}`;
    this.acknowledge(id);
  }

  /** The FSP knows what it just ordered: refresh the picture of a vehicle in contact. */
  private acknowledge(id: string) {
    const v = this.vehicle(id)!;
    if (v.report.contact && !v.depleted) this.report(v);
  }

  private takeOff(v: Vehicle) {
    if (v.state.status === "landed") { v.state.status = "moving"; v.landedAt = undefined; v.announced.clear(); }
  }

  private assign(task: Task, id: string) {
    task.assignee = id;
    task.status = "assigned";
    this.vehicle(id)!.state.taskId = task.id;
    this.planVersion++;
  }

  /** Release whatever the vehicle was doing: deliveries go back to pending, continuous tasks pause. */
  private unassign(id: string, reason?: string) {
    const v = this.vehicle(id)!;
    v.continueOnLostLink = false;
    // a vehicle that drops its current job can't keep the next one either
    if (v.queued) {
      const q = this.tasks.get(v.queued);
      if (q && q.status === "assigned" && q.assignee === id) { q.status = "pending"; q.assignee = null; q.note = reason ?? `${id} could not get to it`; this.triggers.push(`task ${q.id} unassigned`); }
      v.queued = undefined; v.queuedFactor = undefined;
    }
    const task = v.state.taskId ? this.tasks.get(v.state.taskId) : undefined;
    if (task && task.status === "assigned" && task.assignee === id) {
      task.status = "pending";
      task.assignee = null;
      task.note = reason;
      this.triggers.push(`task ${task.id} unassigned`);
    }
    v.state.taskId = null;
    this.planVersion++;
  }

  // ------------------------------------------------------------------ fault injection (instructor)
  private reqSeq = 0;

  inject(f: Injection) {
    this.planVersion++;
    if (this.injectEnvironment(f)) return;
    if (f.kind === "jamming") {
      const id = `EW-${this.zones.length + 1}`;
      this.zones.push({ id, name: f.name ?? `${id} · injected jamming`, kind: "jamming", center: f.center, radiusM: f.radiusM, effects: f.effects, active: true });
      this.emit("EW", "crit", "jamming", `${f.name ?? id}: ${f.effects.map((e) => e.toUpperCase()).join(" + ")} jamming, radius ${(f.radiusM / 1000).toFixed(1)} km`);
      this.triggers.push(`jamming ${id}`);
      return;
    }
    if (f.kind === "stop-jamming") {
      const z = this.zones.find((x) => x.id === f.zone);
      if (z) { z.active = false; this.emit("EW", "info", "jamming", `${z.name}: jamming stopped`); this.triggers.push(`jamming ${z.id} stopped`); }
      return;
    }
    if (f.kind === "search-request") {
      const id = `T-SRCH-${++this.reqSeq}`;
      const near = [...this.sites.values()].sort((a, b) => haversineM(a.pos, f.center) - haversineM(b.pos, f.center))[0];
      const label = f.label ?? `Search a ${(f.radiusM / 1000).toFixed(1)} km area near ${near?.name ?? "the front"}`;
      this.addTask({
        id, type: "search", label, priority: f.priority, status: "pending", assignee: null, createdT: this.t,
        area: { center: f.center, radiusM: f.radiusM }, coverage: 0, requester: near?.name,
        deadline: this.t + (f.priority === 1 ? 60 : f.priority === 2 ? 120 : 240) * 60,
        completion: `${Math.round(SEARCH_DONE * 100)} % of the area seen by an aircraft camera`,
      });
      this.emit(near?.id ?? "SAR", f.priority <= 2 ? "crit" : "warn", "new-task", `P${f.priority} search request: ${label}`);
      this.triggers.push(`new task ${id}`);
      return;
    }
    if (f.kind === "request") {
      const id = `T-REQ-${++this.reqSeq}`;
      this.addTask({
        id, type: "deliver", label: `Deliver ${f.cargo.kg} kg ${f.label} to ${this.siteName(f.to)}`, priority: f.priority, status: "pending",
        assignee: null, cargo: f.cargo, from: "FSP", to: f.to, createdT: this.t, requester: this.siteName(f.to),
        deadline: this.t + (f.priority === 1 ? 60 : f.priority === 2 ? 120 : 240) * 60,
        completion: "Arrived at destination + 2 min unload",
      });
      this.emit(f.to, f.priority <= 2 ? "crit" : "warn", "new-task", `P${f.priority} request from ${this.siteName(f.to)}: ${f.cargo.kg} kg ${f.label}`);
      this.triggers.push(`new task ${id}`);
      return;
    }
    const v = this.vehicle(f.vehicle);
    if (!v || v.destroyed) return;
    if (v.depleted && f.kind !== "repair") return;
    v.epoch++;
    const s = v.state, id = v.spec.id, air = isAir(s.type);
    const addFault = (x: VehicleState["faults"][number]) => { s.faults = [...new Set([...s.faults, x])]; };
    switch (f.kind) {
      case "battery":
        s.energy = Math.max(0, Math.min(1, f.energy));
        addFault("battery");
        v.announced.delete("e20"); v.announced.delete("e10"); v.announced.delete("rtb");
        this.emit(id, "crit", "fault", `Battery failure: state of charge ${Math.round(s.energy * 100)}%`);
        this.triggers.push(`${id} battery fault`);
        break;
      case "motor":
        addFault("motor");
        this.emit(id, "crit", "fault", air ? "Motor failure: emergency landing" : "Drive motor failure: vehicle immobilised");
        this.unassign(id, `${id} broke down (${air ? "motor" : "drive motor"} failure)`);
        v.legs = [];
        v.mode = { kind: "hold" };
        if (air) { s.status = "down"; s.altMsl = s.ground; s.alt = 0; s.order = "emergency landing"; }
        else s.order = "immobilised · drive failure";
        this.triggers.push(`${id} motor fault`);
        break;
      case "sensor":
        addFault("sensor");
        this.emit(id, "warn", "fault", "Sensor failure: camera / EO-IR offline");
        if (v.spec.capabilities.includes("recon.eo_ir")) this.unassign(id, `${id} lost its camera (sensor failure)`);
        this.triggers.push(`${id} sensor fault`);
        break;
      case "gnss":
        addFault("gnss");
        this.emit(id, "warn", "fault", "GNSS receiver failure: navigating on dead reckoning");
        break;
      case "radio":
        addFault("radio");
        this.emit(id, "crit", "fault", "Radio failure: last message before going silent");
        this.report(v); // the last gasp gets out
        break;
      case "destroyed":
        this.emit(id, "crit", "fault", air ? "Vehicle lost: shot down" : "Vehicle lost: destroyed");
        this.unassign(id, `${id} was destroyed`);
        v.depleted = true;
        v.destroyed = true;
        s.status = air ? "down" : "stranded";
        s.order = "LOST";
        s.spd = 0; s.link = 0; s.linkVia = null; s.linkTo = null;
        this.report(v);
        v.report = { ...v.report, contact: false };
        this.triggers.push(`${id} lost`);
        break;
      case "repair":
        if (v.depleted && !v.destroyed) { v.recoveryAt = this.t; this.service(v); }
        s.faults = [];
        this.emit(id, "info", "fault", "Faults cleared (repaired)");
        if (s.status === "down" && !v.depleted) s.status = "holding";
        this.triggers.push(`${id} repaired`);
        break;
    }
    if (!v.depleted) this.acknowledge(id);
  }

  // ------------------------------------------------------------------ script
  private runScript() {
    this.scenario.script.forEach((e, i) => {
      if (this.fired.has(i) || this.t < this.scriptT[i]) return;
      this.fired.add(i);
      this.fire(e);
      this.planVersion++;
    });
  }

  nextScriptT(): number | null {
    const next = this.scriptT.map((t, i) => (this.fired.has(i) ? Infinity : t)).reduce((a, b) => Math.min(a, b), Infinity);
    return Number.isFinite(next) ? next : null;
  }

  private fire(e: ScriptEvent) {
    if (e.kind === "battery-fault") {
      const v = this.vehicle(e.vehicle)!;
      v.state.energy = e.energy;
      v.state.faults = [...new Set([...v.state.faults, "battery" as const])];
      v.announced.delete("e20");
      this.emit(e.vehicle, "crit", "battery-fault", `${e.note}`);
      this.triggers.push(`${e.vehicle} battery fault`);
    } else if (e.kind === "jamming") {
      const z = this.zones.find((x) => x.id === e.zone)!;
      z.active = e.active;
      this.emit("EW", e.active ? "crit" : "info", "jamming", e.active ? `${z.name}: GNSS and radio jamming detected` : `${z.name}: jamming ended`);
      this.triggers.push(`jamming ${z.id}`);
    } else if (e.kind === "new-task") {
      const deadline = this.clockToT(e.task.deadline ?? "23:59");
      this.addTask(fromSpec(e.task, this.t, deadline, e.from, this.siteName(e.task.to)));
      const d = new Date(Date.parse(this.scenario.start) + deadline * 1000);
      const zulu = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}Z`;
      this.emit(e.task.to, "crit", "new-task", `P${e.task.priority} request from ${e.from}: ${e.task.label} (${e.task.cargo.kg} kg) to ${e.task.to}, needed by ${zulu}`);
      this.triggers.push(`new task ${e.task.id}`);
    }
  }

  // ------------------------------------------------------------------ main loop
  step(dtReal: number): void {
    const dt = dtReal * this.speed;
    if (dt <= 0) return;
    this.advance(dt);
  }

  /** Fast-forward to sim time `t` (for the demo's "next event" button). */
  seek(t: number) {
    while (this.t < t) this.advance(Math.min(1, t - this.t));
  }

  private advance(dt: number) {
    this.t += dt;
    this.runScript();
    for (const v of this.vehicles) this.place(v, dt);
    this.updateLinks();
    this.observeEnvironment();
    for (const v of this.vehicles) {
      this.service(v);
      updateSensors(v.state, v.prev, dt, this.t, this.dem);
      this.consequences(v);
      this.scout(v);
      this.sweep(v);
      if (!v.depleted && v.state.link >= LINK_LOST) this.report(v);
      else if (v.report.contact) v.report = { ...v.report, contact: false };
    }
  }

  private report(v: Vehicle) {
    v.state.contact = true;
    v.state.lastContact = this.t;
    v.state.availableAt = this.availableAt(v);
    v.report = {
      ...v.state, pos: [round6(v.state.pos[0]), round6(v.state.pos[1])],
      activity: v.mode.kind === "dwell" ? (v.mode.action === "load" ? "load" : "unload") : undefined,
      activityUntilT: v.mode.kind === "dwell" ? v.mode.untilT : undefined,
      imu: { ...v.state.imu }, gnss: { ...v.state.gnss }, power: { ...v.state.power }, faults: [...v.state.faults],
    };
    // Strip callbacks from routes: only received facts cross the worker boundary.
    // Strip callbacks lazily (observedMode): a deep copy of every route on every report made long jumps at 200 vehicles take ~20 s.
    this.observedModes.set(v.spec.id, { raw: { mode: { ...v.mode } as Mode, depleted: v.depleted, destroyed: v.destroyed, epoch: v.epoch, queued: v.queued } });
  }

  /** Energy an aircraft must keep to fly home from `from` (with reserve): below it, it returns. */
  bingo(s: VehicleState, from: LonLat = s.pos): number {
    const p = this.vehicle(s.id)?.profile ?? PROFILE_DEFAULTS[s.type];
    const minutes = (haversineM(from, this.fsp) / 1000 / p.cruiseKmh) * 60;
    return Math.max(UAV_RTB_AT, energyForMinutes(p, minutes) + UAV_RTB_RESERVE);
  }

  /**
   * When a vehicle will be free of its current one-off job: now if idle, end of delivery (+ unload) or of the
   * drive home; undefined while it holds a continuous job (patrol, relay orbit, river patrol, recon run).
   */
  private availableAt(v: Vehicle): number | undefined {
    const s = v.state, m = v.mode;
    if (v.depleted || v.destroyed) return undefined;
    if (v.recoveryAt !== undefined) return v.recoveryAt;
    if (v.maintenanceAt !== undefined) return v.maintenanceAt;
    const task = s.taskId ? this.tasks.get(s.taskId) : undefined;
    if (m.kind === "dwell") return m.untilT + (m.action === "load" ? (s.etaS ?? 0) + UNLOAD_S : 0);
    if (m.kind === "drive") return this.t + (s.etaS ?? 0) + (m.leg.action === "deliver" || v.legs.some((l) => l.action === "deliver") ? UNLOAD_S : 0);
    if (task && task.type !== "deliver") return undefined; // continuous job
    if (m.kind === "patrol" || m.kind === "river" || m.kind === "waypoints" || (m.kind === "orbit" && m.relay)) return undefined;
    if (m.kind === "goto" && m.then !== "land") return undefined;
    return this.t + (m.kind === "goto" ? (haversineM(s.pos, m.target) / 1000 / v.profile.cruiseKmh) * 3600 : 0);
  }

  /** Resolved planning profile of a vehicle (per-type defaults for unknown ids). */
  profile(id: string): VehicleProfile {
    const v = this.vehicle(id);
    return v ? v.profile : PROFILE_DEFAULTS["ugv.tracked"];
  }

  private consequences(v: Vehicle) {
    const s = v.state;
    if (v.depleted) return;
    const air = isAir(s.type);
    const id = v.spec.id;
    const once = (key: string, fn: () => void) => { if (!v.announced.has(key)) { v.announced.add(key); fn(); } };

    if (s.energy <= 0.2) once("e20", () => this.emit(id, "warn", "battery-low", `Battery low · ${Math.round(s.energy * 100)}%`));
    if (s.energy <= 0.1) once("e10", () => this.emit(id, "crit", "battery-critical", `Battery critical · ${Math.round(s.energy * 100)}%`));
    const goingHome = v.mode.kind === "goto" && v.mode.then === "land";
    if (air && s.energy <= this.bingo(s) && !goingHome && s.status !== "landed") {
      once("rtb", () => {
        this.emit(id, "warn", "failsafe-rtb", `Bingo energy: returning to base at ${Math.round(s.energy * 100)}% (${(haversineM(s.pos, this.fsp) / 1000).toFixed(1)} km out)`);
        this.unassign(id);
        v.mode = { kind: "goto", target: this.fsp, then: "land", label: "RTB" };
        s.order = "RTB · low battery";
        this.triggers.push(`${id} bingo`);
      });
    }
    if (s.energy <= 0) {
      v.depleted = true;
      v.epoch++;
      s.energy = 0;
      s.spd = 0;
      v.legs = [];
      v.mode = { kind: "hold" };
      if (air) {
        s.status = "down"; s.order = "forced landing"; s.altMsl = s.ground; s.alt = 0;
        this.emit(id, "crit", "forced-landing", "Battery depleted · forced landing");
      } else {
        s.status = "stranded"; s.order = "stranded · battery depleted";
        this.emit(id, "crit", "battery-depleted", "Battery depleted · vehicle stranded");
      }
      if (s.link >= LINK_LOST) this.report(v);
      s.link = 0; s.linkVia = null; s.linkTo = null; s.contact = false;
      v.report = { ...v.report, contact: false };
      this.unassign(id, `${id} ran out of power`);
      this.triggers.push(`${id} out of power`);
      return;
    }

    if (!v.lostLink && s.link < LINK_LOST) {
      v.lostLink = true;
      v.lostAt = this.t;
      const carryOn = !air && v.continueOnLostLink;
      this.emit(id, carryOn ? "warn" : "crit", "link-lost", air ? "Lost link · failsafe return to base"
        : carryOn ? "Out of radio range as planned · continuing its approved route" : `Lost link${s.jammed ? " (jamming)" : ""} · holding position`);
      if (air && !goingHome) {
        this.unassign(id);
        v.mode = { kind: "goto", target: this.fsp, then: "land", label: "RTB" };
        s.order = "RTB · lost link";
      } else if (!air && !carryOn) s.status = "lost-link";
      v.report = { ...v.report, contact: false };
      this.triggers.push(`${id} lost link`);
    } else if (v.lostLink && s.link >= LINK_RESTORED) {
      v.lostLink = false;
      this.emit(id, "info", "link-restored", `Link restored after ${Math.round(this.t - v.lostAt)} s${s.linkVia && s.linkVia !== "FSP" ? ` via ${s.linkVia}` : ""}`);
      this.planVersion++;
    }
  }

  // ------------------------------------------------------------------ movement
  private place(v: Vehicle, dt: number): void {
    const s = v.state, m = v.mode;
    if (s.status === "lost" || v.depleted) { s.spd = 0; return; }
    if (v.lostLink && !isAir(s.type) && !v.continueOnLostLink) { s.spd = 0; s.status = "lost-link"; return; }
    if (s.faults.includes("motor")) { s.spd = 0; if (!isAir(s.type)) s.status = "holding"; return; }
    if (s.status === "landed" && m.kind === "hold") {
      s.spd = 0;
      // Ground crew swaps the battery; the aircraft is ready again after SWAP_S.
      if (v.landedAt !== undefined && this.t - v.landedAt >= SWAP_S && s.energy < 1) {
        s.energy = 1;
        s.order = "ready at FSP";
        v.announced.clear();
        this.emit(v.spec.id, "info", "task", "Battery swapped · ready for tasking");
        this.triggers.push(`${v.spec.id} ready`);
      }
      return;
    }
    if (!isAir(s.type) && m.kind === "hold" && this.atFsp(v) && s.energy < 1) {
      s.energy = Math.min(1, s.energy + (dt / 60) * UGV_CHARGE_PER_MIN);
    }
    const p = v.profile, kg = s.payload?.kg ?? 0;
    const kmh = p.cruiseKmh;
    if (m.kind === "drive") {
      const { route, cum } = m;
      // road-class speeds are for a 20 km/h reference vehicle: scale by this vehicle's cruise speed and load
      const gf = (p.cruiseKmh / 20) * loadSpeedFactor(p, kg);
      const total = cum.at(-1)!;
      const i0 = segmentAt(cum, m.progressM);
      // weather and road conditions on this road segment (ground truth)
      const edge = route.segEdge?.[i0] ?? -1;
      const fx = edge >= 0 ? roadEffect(this.environment, this.roads.roughness(edge), this.roads.edgeMid(edge)) : null;
      if (fx?.blocked) { this.roadBlocked(v, fx.conditionId); return; }
      const before = m.progressM;
      m.progressM = Math.min(total, m.progressM + ((route.segSpeed[i0] * gf * (fx?.speedFactor ?? 1)) / 3.6) * dt);
      const cold = coldFactor(weatherAt(this.environment, s.pos).temperatureC);
      s.energy = Math.max(0, s.energy - energyForMetres(p, m.progressM - before, kg) * (fx?.energyFactor ?? 1) * cold);
      const i = segmentAt(cum, m.progressM);
      const a = route.path[i], b = route.path[i + 1] ?? a;
      s.pos = lerp(a, b, (m.progressM - cum[i]) / (cum[i + 1] - cum[i] || 1));
      if (a !== b) s.hdg = bearingDeg(a, b);
      const done = m.progressM >= total;
      s.spd = done ? 0 : route.segSpeed[i] * gf;
      // distance/ETA to the final destination across remaining legs
      let rem = total - m.progressM;
      let eta = (cum[i + 1] - m.progressM) / ((route.segSpeed[i] * gf) / 3.6);
      for (let k = i + 1; k < route.segSpeed.length; k++) eta += (cum[k + 1] - cum[k]) / ((route.segSpeed[k] * gf) / 3.6);
      for (const l of v.legs) { const d = haversineM(m.leg.to, l.to) * 1.3; rem += d; eta += d / (15 / 3.6) + LOAD_S; }
      s.remainingM = Math.round(rem);
      s.etaS = Math.round(eta);
      s.status = done ? "arrived" : m.leg.action === "home" ? "rtb" : "moving";
      if (done) this.arrive(v, m.leg);
    } else if (m.kind === "dwell") {
      s.spd = 0;
      s.status = "holding";
      if (this.t >= m.untilT) {
        if (m.action === "load") {
          const task = s.taskId ? this.tasks.get(s.taskId) : undefined;
          if (task?.cargo) s.payload = { ...task.cargo };
          this.emit(v.spec.id, "info", "task", `Loaded ${task?.cargo?.kind ?? "cargo"} (${task?.cargo?.kg ?? 0} kg)`);
        } else {
          this.completeDelivery(v);
        }
        const next = v.legs.shift();
        if (next) this.startDrive(v, next); else v.mode = { kind: "hold" };
        // a queued delivery starts as soon as this one is done
        if (m.action === "deliver" && v.queued && !v.state.taskId) {
          const q = v.queued;
          v.queued = undefined;
          const task = this.tasks.get(q);
          if (task && task.status === "assigned" && task.assignee === v.spec.id && this.queueGuard && !this.queueGuard(v.spec.id, q)) {
            task.status = "pending"; task.assignee = null;
            this.emit(v.spec.id, "warn", "task", "Queued job withdrawn: control authorization changed");
          } else if (task && task.status === "assigned" && task.assignee === v.spec.id) {
            this.emit(v.spec.id, "info", "task", `Starting its next delivery: ${task.label}`);
            this.cmdDeliver(v.spec.id, q, v.queuedFactor);
          }
          v.queuedFactor = undefined;
        }
      }
    } else if (m.kind === "patrol" || m.kind === "goto") {
      const target = m.kind === "patrol" ? (m.toB ? m.b : m.a) : m.target;
      const d = haversineM(s.pos, target);
      s.hdg = bearingDeg(s.pos, target);
      const air = this.airborne(v);
      const spd = air ? air.groundKmh : kmh;
      const stepM = (spd / 3.6) * dt;
      s.pos = stepM >= d ? target : destination(s.pos, s.hdg, stepM);
      s.spd = spd;
      s.status = m.kind === "goto" && m.then === "land" ? "rtb" : "moving";
      this.drain(v, dt, air?.energyFactor);
      if (stepM >= d) {
        if (m.kind === "patrol") m.toB = !m.toB;
        else if (m.then === "land") {
          s.status = "landed"; s.spd = 0; s.order = "landed at FSP · battery swap";
          v.landedAt = this.t;
          v.mode = { kind: "hold" };
          this.emit(v.spec.id, "info", "landed", "Landed at FSP");
          this.planVersion++;
        } else {
          v.mode = m.then;
          s.order = m.label === "relay" ? "relay orbit" : m.label === "recon" ? s.order.replace("→ ", "") : s.order;
        }
      }
    } else if (m.kind === "waypoints") {
      const target = m.pts[m.i];
      const d = haversineM(s.pos, target);
      s.hdg = bearingDeg(s.pos, target);
      const air = this.airborne(v);
      const spd = air ? air.groundKmh : kmh;
      const stepM = (spd / 3.6) * dt;
      s.pos = stepM >= d ? target : destination(s.pos, s.hdg, stepM);
      s.spd = spd;
      s.status = "moving";
      this.drain(v, dt, air?.energyFactor);
      if (stepM >= d) {
        if (m.i + m.dir < 0 || m.i + m.dir >= m.pts.length) m.dir = m.dir === 1 ? -1 : 1;
        m.i += m.dir;
      }
    } else if (m.kind === "river") {
      const total = m.cum.at(-1)!;
      // the current flows in the direction the waterway is drawn: faster downstream, slower upstream
      const current = this.environment.rivers.find((r) => r.waterway === m.waterway)?.currentKmh ?? 0;
      const boatKmh = riverKmh(p, current, m.forward);
      m.progressM += (m.forward ? 1 : -1) * (boatKmh / 3.6) * dt;
      if (m.progressM >= total) { m.progressM = total; m.forward = false; }
      if (m.progressM <= 0) { m.progressM = 0; m.forward = true; }
      const i = segmentAt(m.cum, m.progressM);
      const a = m.path[i], b = m.path[i + 1] ?? a;
      s.pos = lerp(a, b, (m.progressM - m.cum[i]) / (m.cum[i + 1] - m.cum[i] || 1));
      s.hdg = m.forward ? bearingDeg(a, b) : bearingDeg(b, a);
      s.spd = boatKmh;
      s.status = "moving";
      this.drain(v, dt);
    } else if (m.kind === "orbit") {
      const air = this.airborne(v);
      if (v.mode !== m) return; // grounded by wind: it was just sent home
      const stepM = (kmh / 3.6) * dt;
      const r = haversineM(m.center, s.pos);
      if (Math.abs(r - m.radiusM) > stepM * 1.5) {
        // Not on the circle yet: fly to it at normal speed, never snap.
        if (r > 1) m.angle = bearingDeg(m.center, s.pos);
        const target = destination(m.center, m.angle, m.radiusM);
        s.hdg = bearingDeg(s.pos, target);
        s.pos = destination(s.pos, s.hdg, Math.min(stepM, haversineM(s.pos, target)));
      } else {
        m.angle = (m.angle + (stepM / m.radiusM) * (180 / Math.PI)) % 360;
        s.pos = destination(m.center, m.angle, m.radiusM);
        s.hdg = (m.angle + 90) % 360;
      }
      s.spd = kmh;
      s.status = "orbiting";
      this.drain(v, dt, air?.energyFactor);
    } else {
      s.spd = 0;
      if (s.status !== "landed") s.status = isAir(s.type) ? "holding" : s.status === "arrived" ? "arrived" : "holding";
    }
  }

  private arrive(v: Vehicle, leg: Leg) {
    const s = v.state;
    if (leg.action === "load") {
      v.mode = { kind: "dwell", untilT: this.t + LOAD_S, action: "load" };
      s.order = "loading at FSP";
    } else if (leg.action === "deliver") {
      v.mode = { kind: "dwell", untilT: this.t + UNLOAD_S, action: "deliver" };
      s.order = `unloading at ${leg.toName}`;
      this.emit(v.spec.id, "info", "arrived", `Arrived at ${leg.toName} · unloading`);
    } else if (leg.action === "home") {
      v.mode = { kind: "hold" };
      s.order = "at FSP";
      this.emit(v.spec.id, "info", "arrived", "Back at FSP");
      this.planVersion++;
    } else {
      v.mode = { kind: "hold" };
      s.order = `at ${leg.toName}`;
    }
  }

  private completeDelivery(v: Vehicle) {
    const task = v.state.taskId ? this.tasks.get(v.state.taskId) : undefined;
    if (task) {
      task.status = "done";
      task.doneT = this.t;
      const late = task.deadline !== undefined && this.t > task.deadline;
      this.emit(v.spec.id, late ? "warn" : "info", "delivered", `Delivered ${task.cargo?.kind ?? "cargo"} to ${task.to}${late ? " · LATE" : ""}`);
    }
    v.state.payload = undefined;
    v.state.taskId = null;
    v.state.order = `at ${task?.to ?? "site"} · empty`;
    this.planVersion++;
  }

  private drain(v: Vehicle, dt: number, factor = 1) {
    const cold = coldFactor(weatherAt(this.environment, v.state.pos).temperatureC);
    v.state.energy = Math.max(0, v.state.energy - energyForMinutes(v.profile, dt / 60) * (isAir(v.spec.type) ? factor : cold));
  }

  /** Wind and cold on a flying aircraft; sends it home if the wind exceeds its limit. Null for non-aircraft. */
  private airborne(v: Vehicle) {
    if (!isAir(v.spec.type)) return null;
    const s = v.state, wx = weatherAt(this.environment, s.pos);
    const fx = airEffect(v.profile, wx, s.hdg);
    const m = v.mode;
    const goingHome = m.kind === "goto" && m.then === "land";
    if (fx.grounded && !goingHome && s.status !== "landed") {
      if (!v.announced.has("wind")) {
        v.announced.add("wind");
        this.emit(v.spec.id, "warn", "failsafe-rtb", `Wind ${Math.round(wx.windKmh)} km/h above its ${v.profile.maxWindKmh} km/h limit: returning to base`);
        this.unassign(v.spec.id, `${v.spec.id} was grounded by wind (${Math.round(wx.windKmh)} km/h)`);
        v.mode = { kind: "goto", target: this.fsp, then: "land", label: "RTB" };
        s.order = "RTB · wind above limit";
        this.triggers.push(`${v.spec.id} grounded by wind`);
      }
    } else if (!fx.grounded) v.announced.delete("wind");
    return fx;
  }

  /** A UGV reached a blocked road: it stops with its cargo on board and its task goes back to the planner. */
  private roadBlocked(v: Vehicle, conditionId?: string) {
    const s = v.state, id = v.spec.id;
    const c = this.environment.roads.find((x) => x.id === conditionId);
    const where = c?.name ?? "the road ahead";
    s.spd = 0;
    v.legs = [];
    v.mode = { kind: "hold" };
    s.status = "holding";
    s.order = `road blocked (${where}) · holding`;
    this.emit(id, "warn", "fault", `Road blocked: ${where}. Holding with cargo on board.`);
    this.unassign(id, `${id} found the road blocked (${where})`);
    // the vehicle has seen it: the operator now knows
    if (c && !this.known.roads.some((x) => x.id === c.id)) this.known.roads.push(structuredClone(c));
    this.triggers.push(`${id} road blocked`);
    this.planVersion++;
  }

  // ------------------------------------------------------------------ comms & EW
  jamFactor(pos: LonLat, air: boolean): number {
    for (const z of this.zones) {
      if (z.active && z.effects.includes("radio") && haversineM(pos, z.center) <= z.radiusM) return air ? JAM_AIR : JAM_GROUND;
    }
    return 1;
  }

  /** Vehicles currently relaying (relay-capable aircraft on a relay orbit). */
  relays(): Vehicle[] {
    return this.vehicles.filter((v) => v.mode.kind === "orbit" && v.mode.relay && !v.depleted && isAir(v.spec.type));
  }

  private updateLinks(): void {
    const q = (d: number, range: number) => Math.max(0, Math.min(1, 1 - (d / range) ** 2));
    const relays = this.relays();
    const order = [...this.vehicles].sort((a, b) => Number(isAir(b.spec.type)) - Number(isAir(a.spec.type)));
    for (const v of order) {
      const s = v.state;
      if (v.depleted) continue;
      if (s.faults.includes("radio")) { s.link = 0; s.linkVia = null; s.linkTo = null; continue; }
      const air = isAir(s.type);
      const jam = this.jamFactor(s.pos, air);
      s.jammed = jam < 1;
      let best = q(haversineM(s.pos, this.fsp), v.profile.radioRangeM * jam);
      let via: string | null = "FSP";
      let to: LonLat | null = this.fsp;
      if (!air) {
        for (const r of relays) {
          const hop = Math.min(r.state.link, q(haversineM(s.pos, r.state.pos), r.profile.relayRangeM * jam));
          if (hop > best) { best = hop; via = r.spec.id; to = r.state.pos; }
        }
      }
      if (best <= 0) { via = null; to = null; }
      s.link = Math.round(best * 100) / 100;
      s.linkVia = via;
      s.linkTo = to;
    }
  }

  // ------------------------------------------------------------------ recon coverage
  private cellKey(p: LonLat) { return `${Math.floor(p[0] / CELL_LON)},${Math.floor(p[1] / CELL_LAT)}`; }

  private scout(v: Vehicle) {
    if (!v.report.contact || v.state.link < LINK_LOST) return;
    if (!v.spec.capabilities.includes("recon.eo_ir") || !isAir(v.spec.type) || v.depleted || v.state.status === "landed" || v.state.faults.includes("sensor")) return;
    const i = Math.floor(v.state.pos[0] / CELL_LON), j = Math.floor(v.state.pos[1] / CELL_LAT);
    // fog narrows what the camera usefully sees: only the cell below instead of the 3×3 around it
    const k = sensorFactor(weatherAt(this.environment, v.state.pos)) < 1 ? 0 : 1;
    for (let di = -k; di <= k; di++) for (let dj = -k; dj <= k; dj++) this.coverage.set(`${i + di},${j + dj}`, this.t);
  }

  /** Last time a recon aircraft saw this point (sim s), or -Infinity. */
  lastSeen(p: LonLat): number {
    return this.coverage.get(this.cellKey(p)) ?? -Infinity;
  }

  /** Share of a path scouted within the freshness window, and the mean age of those passes. */
  scouted(path: LonLat[]): { fraction: number; ageS: number } {
    const pts = thin(path, 300);
    let ok = 0, age = 0;
    for (const p of pts) {
      const seen = this.lastSeen(p);
      if (this.t - seen <= SCOUT_FRESH_S) { ok++; age += this.t - seen; }
    }
    return { fraction: pts.length ? ok / pts.length : 0, ageS: ok ? age / ok : Infinity };
  }

  // ------------------------------------------------------------------ outputs
  snapshot(): VehicleState[] {
    return this.vehicles.map((v) => v.report);
  }

  /** The last reported activity of a vehicle, without callbacks (safe to clone and send to the planner worker). */
  private observedMode(id: string): ObservedMode {
    const e = this.observedModes.get(id)!;
    return (e.clean ??= JSON.parse(JSON.stringify(e.raw)) as ObservedMode);
  }

  /** An immutable operator picture, never a copy of the simulator's hidden state. */
  observedFrame(): ObservedFrame {
    for (const task of this.tasks.values()) {
      const previous = this.knownTasks.get(task.id);
      const carrier = task.assignee ?? previous?.assignee;
      if (!previous || !carrier || this.vehicle(carrier)?.report.contact) this.knownTasks.set(task.id, structuredClone(task));
    }
    return structuredClone({
      t: this.t,
      environment: this.known,
      vehicles: this.vehicles.map((v) => ({ spec: v.spec, report: v.report, ...this.observedMode(v.spec.id), recoveryAt: v.recoveryAt })),
      tasks: [...this.knownTasks.values()], zones: this.zones, coverage: [...this.coverage],
    });
  }

  // ------------------------------------------------------------------ environment
  /** Exercise control changes the real weather, roads or river. The operator learns of it only via forecasts and reports. */
  private injectEnvironment(f: Injection): f is Extract<Injection, { kind: "weather" | "clear-weather" | "river-current" | "road-condition" | "clear-road-condition" }> {
    const env = this.environment;
    const quiet = (text: string) => this.emit("WX", "info", "weather", text, "simulation"); // instructor-side record only
    if (f.kind === "weather") {
      if (!f.center) {
        const g = env.weather.find((c) => !c.center) ?? env.weather[0];
        Object.assign(g, pick(f));
        quiet(`Weather (whole map) now: ${describeWeather(g)}`);
      } else {
        const base = weatherAt(env, f.center);
        const cell: WeatherCell = { ...base, ...pick(f), id: `WX-${++this.envSeq}`, name: f.name ?? `Weather cell ${this.envSeq}`, center: f.center, radiusM: f.radiusM ?? 10_000 };
        env.weather.push(cell);
        quiet(`${cell.name}: ${describeWeather(cell)} within ${((cell.radiusM ?? 0) / 1000).toFixed(0)} km`);
      }
      return true;
    }
    if (f.kind === "clear-weather") {
      const i = env.weather.findIndex((c) => c.id === f.id);
      if (i >= 0 && env.weather[i].center) env.weather.splice(i, 1);
      else if (i >= 0) Object.assign(env.weather[i], { ...CALM_WEATHER, id: env.weather[i].id, name: env.weather[i].name });
      quiet(`Weather ${f.id} cleared`);
      return true;
    }
    if (f.kind === "river-current") {
      const r = env.rivers.find((x) => x.waterway === f.waterway);
      if (r) r.currentKmh = f.currentKmh; else env.rivers.push({ waterway: f.waterway, currentKmh: f.currentKmh });
      quiet(`River ${f.waterway}: current ${f.currentKmh} km/h`);
      return true;
    }
    if (f.kind === "road-condition") {
      const id = `RC-${++this.envSeq}`;
      env.roads.push({ id, name: f.name ?? (f.condition === "blocked" ? `road cut ${this.envSeq}` : `damaged road ${this.envSeq}`), center: f.center, radiusM: f.radiusM, condition: f.condition, since: this.t });
      quiet(`${f.condition === "blocked" ? "Road blocked" : "Road damaged"} near ${f.center[1].toFixed(3)}, ${f.center[0].toFixed(3)} (${id})`);
      return true;
    }
    if (f.kind === "clear-road-condition") {
      env.roads = env.roads.filter((c) => c.id !== f.id);
      quiet(`Road condition ${f.id} cleared`);
      return true;
    }
    return false;
  }

  /**
   * What the operator learns about the environment: a forecast every FORECAST_S, local weather and river reports
   * from vehicles in contact, and road damage when a vehicle in contact is close to it or a recon drone has
   * flown over it since it appeared.
   */
  private observeEnvironment() {
    const truth = this.environment, known = this.known;
    const said = (text: string, trigger: string) => { this.emit("WX", "info", "weather", text, "telemetry"); this.triggers.push(trigger); this.planVersion++; };
    if (this.t - this.lastForecast >= FORECAST_S) {
      this.lastForecast = this.t;
      const before = JSON.stringify(known.weather) + JSON.stringify(known.rivers);
      known.weather = structuredClone(truth.weather);
      known.rivers = structuredClone(truth.rivers);
      if (JSON.stringify(known.weather) + JSON.stringify(known.rivers) !== before) said(`Weather forecast update: ${describeWeather(weatherAt(known, this.fsp))} at the FSP`, "weather forecast");
    }
    const reporters = this.vehicles.filter((v) => !v.depleted && v.state.link >= LINK_LOST);
    for (const v of reporters) {
      const t = weatherAt(truth, v.state.pos), k = weatherAt(known, v.state.pos);
      const same = t.windKmh === k.windKmh && t.rain === k.rain && t.fog === k.fog && t.temperatureC === k.temperatureC && t.windFromDeg === k.windFromDeg;
      if (!same) {
        const i = known.weather.findIndex((c) => c.id === t.id);
        if (i >= 0) known.weather[i] = structuredClone(t); else known.weather.push(structuredClone(t));
        said(`${v.spec.id} reports ${describeWeather(t)}`, `${v.spec.id} weather report`);
      }
      if (v.mode.kind === "river" && v.mode.waterway) {
        const tr = truth.rivers.find((r) => r.waterway === (v.mode as { waterway?: string }).waterway);
        const kr = known.rivers.find((r) => r.waterway === tr?.waterway);
        if (tr && (!kr || kr.currentKmh !== tr.currentKmh)) {
          if (kr) kr.currentKmh = tr.currentKmh; else known.rivers.push({ ...tr });
          said(`${v.spec.id} reports the ${tr.waterway} current at ${tr.currentKmh} km/h`, `${v.spec.id} river report`);
        }
      }
    }
    // road damage: seen by a vehicle close to it, or by a recon pass after it appeared
    for (const c of truth.roads) {
      if (known.roads.some((k) => k.id === c.id)) continue;
      const near = reporters.find((v) => haversineM(v.state.pos, c.center) <= c.radiusM + 400);
      const scouted = this.lastSeen(c.center) > (c.since ?? 0);
      if (near || scouted) {
        known.roads.push(structuredClone(c));
        said(`${near ? `${near.spec.id} reports` : "Recon shows"} the road ${c.condition === "blocked" ? "blocked" : "damaged"}: ${c.name}`, `road ${c.id} reported`);
      }
    }
    // cleared damage is noticed the same way (or by the next forecast)
    for (const k of [...known.roads]) {
      if (truth.roads.some((c) => c.id === k.id)) continue;
      const near = reporters.some((v) => haversineM(v.state.pos, k.center) <= k.radiusM + 400) || this.lastSeen(k.center) > this.lastForecast - FORECAST_S;
      if (near || this.t - this.lastForecast < 1) {
        known.roads = known.roads.filter((x) => x.id !== k.id);
        said(`Road open again: ${k.name}`, `road ${k.id} reopened`);
      }
    }
  }

  /** Ground truth for exercise control (the injector console). */
  truth(): TruthVehicle[] {
    return this.vehicles.map((v) => ({
      id: v.spec.id, pos: [round6(v.state.pos[0]), round6(v.state.pos[1])], energy: v.state.energy, status: v.state.status,
      link: v.state.link, faults: [...v.state.faults], depleted: v.depleted, destroyed: !!v.destroyed, recoveryAt: v.recoveryAt,
    }));
  }

  /** The scenario's scripted injects and whether each has fired. */
  scriptState(): ScriptItem[] {
    return this.scenario.script.map((e, i) => ({
      index: i, at: e.at, t: this.scriptT[i], kind: e.kind, fired: this.fired.has(i),
      label: e.kind === "battery-fault" ? `${e.vehicle} battery cell failure → ${Math.round(e.energy * 100)}%`
        : e.kind === "jamming" ? `${this.zones.find((z) => z.id === e.zone)?.name ?? e.zone}: jamming ${e.active ? "starts" : "ends"}`
        : `P${e.task.priority} request: ${e.task.label} (${e.task.cargo.kg} kg) → ${this.siteName(e.task.to)}`,
    }));
  }

  /** Fire a scripted inject now (exercise control), instead of waiting for its time. */
  fireScript(i: number) {
    const e = this.scenario.script[i];
    if (!e || this.fired.has(i)) return;
    this.fired.add(i);
    this.fire(e);
    this.planVersion++;
  }

  /** Worker mirror: it is never advanced and contains only received observations. */
  loadObservedFrame(frame: ObservedFrame) {
    this.t = frame.t;
    // the planner's mirror only knows forecasts and reports
    this.environment = structuredClone(frame.environment);
    this.known = structuredClone(frame.environment);
    // the fleet may differ from the mirror's own scenario (e.g. a scale scenario): match it to the frame
    const ids = new Set(frame.vehicles.map((x) => x.spec.id));
    for (let i = this.vehicles.length - 1; i >= 0; i--) if (!ids.has(this.vehicles[i].spec.id)) this.vehicles.splice(i, 1);
    for (const item of frame.vehicles) {
      const v = this.vehicle(item.spec.id) ?? (this.vehicles.push(this.spawn(item.spec)), this.vehicle(item.spec.id)!);
      Object.assign(v, item, { state: structuredClone(item.report), legs: [] });
    }
    this.tasks.clear();
    for (const task of frame.tasks) this.tasks.set(task.id, task);
    this.zones.splice(0, this.zones.length, ...frame.zones);
    this.coverage = new Map(frame.coverage);
  }

  private routeElev = new WeakMap<object, RoutePath>();
  private elevated(key: object, path: LonLat[]): RoutePath {
    let p = this.routeElev.get(key);
    if (!p) {
      p = path.map(([lon, lat]) => [lon, lat, Math.round(this.dem.elevation([lon, lat]) * 10) / 10] as [number, number, number]);
      this.routeElev.set(key, p);
    }
    return p;
  }

  routes(): Record<string, RoutePath> {
    const out: Record<string, RoutePath> = {};
    for (const v of this.vehicles) {
      const mode = this.observedModes.get(v.spec.id)?.raw.mode;
      if (mode?.kind === "river") out[v.spec.id] = this.elevated(mode.path, mode.path);
      else if (mode?.kind === "drive") out[v.spec.id] = this.elevated(mode.route, mode.route.path);
    }
    return out;
  }
}

function fromSpec(spec: TaskSpec, t: number, deadline: number, requester: string, toName: string): Task {
  return {
    id: spec.id, type: "deliver", label: `Deliver ${spec.cargo.kg} kg ${spec.label.charAt(0).toLowerCase()}${spec.label.slice(1)} to ${toName}`,
    priority: spec.priority, status: "pending", assignee: null,
    cargo: spec.cargo, from: spec.from, to: spec.to, deadline, createdT: t, requester,
    completion: "Arrived at destination + 2 min unload",
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Points along a polyline at roughly `stepM` spacing (always keeps the ends). */
export function thin(path: LonLat[], stepM: number): LonLat[] {
  if (path.length < 2) return path;
  const out: LonLat[] = [path[0]];
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    acc += haversineM(path[i - 1], path[i]);
    if (acc >= stepM) { out.push(path[i]); acc = 0; }
  }
  if (out.at(-1) !== path.at(-1)) out.push(path.at(-1)!);
  return out;
}

function sliceByKm(path: LonLat[], fromKm: number, toKm: number): LonLat[] {
  const cum = cumulative(path);
  const a = fromKm * 1000, b = toKm * 1000;
  const out: LonLat[] = [];
  for (let i = 0; i < path.length; i++) if (cum[i] >= a && cum[i] <= b) out.push(path[i]);
  return out.length > 1 ? out : path.slice(0, 2);
}

function cumulative(path: LonLat[]): number[] {
  const c = [0];
  for (let i = 1; i < path.length; i++) c.push(c[i - 1] + haversineM(path[i - 1], path[i]));
  return c;
}

export function segmentAt(cum: number[], x: number): number {
  let lo = 0, hi = cum.length - 2;
  if (x >= cum[hi]) return Math.max(0, hi);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= x) lo = mid; else hi = mid - 1;
  }
  return lo;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Weather fields present on an inject (absent ones keep their current value). */
function pick(f: { windKmh?: number; windFromDeg?: number; rain?: 0 | 1 | 2; fog?: boolean; temperatureC?: number }): Partial<WeatherCell> {
  const out: Partial<WeatherCell> = {};
  if (f.windKmh !== undefined) out.windKmh = f.windKmh;
  if (f.windFromDeg !== undefined) out.windFromDeg = f.windFromDeg;
  if (f.rain !== undefined) out.rain = f.rain;
  if (f.fog !== undefined) out.fog = f.fog;
  if (f.temperatureC !== undefined) out.temperatureC = f.temperatureC;
  return out;
}
