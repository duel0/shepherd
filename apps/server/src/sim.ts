// Simulation core: kinematics, energy, comms. Deterministic for a given scenario.
import {
  bearingDeg, destination, haversineM, isAir, lerp,
  type LonLat, type RoutePath, type Scenario, type Site, type VehicleSpec, type VehicleState,
} from "@shepherd/shared";
import type { Roads, Route } from "./roads";
import type { Dem } from "./dem";
import { CRUISE_MSL, updateSensors, type Prev } from "./sensors";

/** Energy use. UGV: share of battery per km; UAVs: share per minute airborne. */
const UGV_ENERGY_PER_KM = 0.02; // ≈ 50 km per charge
/** USVs use the per-minute table too (electric drive, ≈4 h endurance). */
const UAV_ENERGY_PER_MIN: Record<string, number> = { "uav.vtol": 1 / 90, "uav.multirotor": 1 / 60, "usv.surface": 1 / 240 };
const UAV_SPEED_KMH: Record<string, number> = { "uav.vtol": 60, "uav.multirotor": 40, "usv.surface": 18 };

/** Radio ranges in metres (line of sight not modelled yet). */
const RANGE_GROUND_M = 12_000; // UGV ↔ FSP or relay
const RANGE_AIR_M = 30_000; // UAV/relay ↔ FSP

type Mode =
  | { kind: "drive"; to: string; route: Route; cum: number[]; progressM: number }
  | { kind: "patrol"; a: LonLat; b: LonLat; names: [string, string]; toB: boolean }
  | { kind: "orbit"; center: LonLat; radiusM: number; angle: number }
  | { kind: "river"; name: string; path: LonLat[]; cum: number[]; progressM: number; forward: boolean }
  | { kind: "hold" };

interface Vehicle {
  spec: VehicleSpec;
  state: VehicleState;
  mode: Mode;
  prev: Prev;
}

export class Simulation {
  /** seconds since scenario start */
  t = 0;
  speed = 1;
  readonly sites: Map<string, Site>;
  private vehicles: Vehicle[] = [];

  constructor(readonly scenario: Scenario, private roads: Roads, private dem: Dem, private waterways: Map<string, LonLat[]> = new Map()) {
    this.sites = new Map(scenario.sites.map((s) => [s.id, s]));
    this.vehicles = scenario.vehicles.map((spec) => this.spawn(spec));
    this.updateLinks();
  }

  private site(id: string): LonLat {
    const s = this.sites.get(id);
    if (!s) throw new Error(`unknown site ${id}`);
    return s.pos;
  }

  private spawn(spec: VehicleSpec): Vehicle {
    const ground = this.dem.elevation(spec.pos);
    const altMsl = CRUISE_MSL[spec.type] ?? ground;
    const state: VehicleState = {
      id: spec.id, type: spec.type, pos: spec.pos, alt: 0, altMsl, ground, vs: 0, hdg: 0, spd: 0,
      energy: spec.energy, link: 1, linkVia: "FSP", linkTo: null, status: "holding", order: "hold", payload: spec.payload,
      imu: { roll: 0, pitch: 0, yawRate: 0, ax: 0, ay: 0, az: 1 },
      gnss: { fix: "3D", sats: 14, hdop: 0.8 },
      power: { voltage: 0, current: 0, tempC: 20 },
      rssi: -50,
    };
    const o = spec.order;
    let mode: Mode = { kind: "hold" };
    if (o.kind === "drive") {
      const route = this.roads.route(spec.pos, this.site(o.to));
      if (route) {
        const cum = cumulative(route.path);
        mode = { kind: "drive", to: o.to, route, cum, progressM: Math.min(o.startKm * 1000, cum.at(-1)!) };
        state.order = `→ ${o.to}`;
      }
    } else if (o.kind === "patrol") {
      mode = { kind: "patrol", a: this.site(o.between[0]), b: this.site(o.between[1]), names: o.between, toB: true };
      state.order = `recon ${o.between[0]}↔${o.between[1]}`;
    } else if (o.kind === "river") {
      const full = this.waterways.get(o.waterway);
      if (full) {
        const path = sliceByKm(full, o.fromKm, o.toKm);
        mode = { kind: "river", name: o.waterway, path, cum: cumulative(path), progressM: 0, forward: true };
        state.order = `river patrol ${o.waterway} km ${o.fromKm}–${o.toKm}`;
      }
    } else if (o.kind === "orbit") {
      mode = { kind: "orbit", center: o.at, radiusM: o.radiusM, angle: 0 };
      state.order = "relay orbit";
    }
    const v: Vehicle = { spec, state, mode, prev: { hdg: 0, spd: 0, altMsl } };
    this.place(v, 0);
    v.prev.hdg = state.hdg;
    updateSensors(state, v.prev, 0, 0, this.dem);
    return v;
  }

  /** Advance the world by dtReal seconds of wall-clock time. */
  step(dtReal: number): void {
    const dt = dtReal * this.speed;
    if (dt <= 0) return;
    this.t += dt;
    for (const v of this.vehicles) this.place(v, dt);
    this.updateLinks();
    for (const v of this.vehicles) updateSensors(v.state, v.prev, dt, this.t, this.dem);
  }

  private place(v: Vehicle, dt: number): void {
    const s = v.state, m = v.mode;
    if (s.status === "lost") return;
    if (m.kind === "drive") {
      const { route, cum } = m;
      const total = cum.at(-1)!;
      const i0 = segmentAt(cum, m.progressM);
      const kmh = route.segSpeed[i0];
      const before = m.progressM;
      m.progressM = Math.min(total, m.progressM + (kmh / 3.6) * dt);
      s.energy = Math.max(0, s.energy - ((m.progressM - before) / 1000) * UGV_ENERGY_PER_KM);
      const i = segmentAt(cum, m.progressM);
      const a = route.path[i], b = route.path[i + 1] ?? a;
      const segLen = cum[i + 1] - cum[i] || 1;
      s.pos = lerp(a, b, (m.progressM - cum[i]) / segLen);
      if (a !== b) s.hdg = bearingDeg(a, b);
      const done = m.progressM >= total;
      s.spd = done ? 0 : route.segSpeed[i];
      s.remainingM = Math.round(total - m.progressM);
      let eta = (cum[i + 1] - m.progressM) / (route.segSpeed[i] / 3.6);
      for (let k = i + 1; k < route.segSpeed.length; k++) eta += (cum[k + 1] - cum[k]) / (route.segSpeed[k] / 3.6);
      s.etaS = done ? 0 : Math.round(eta);
      s.status = done ? "arrived" : "moving";
      if (done) s.order = `at ${m.to}`;
    } else if (m.kind === "patrol") {
      const target = m.toB ? m.b : m.a;
      const kmh = UAV_SPEED_KMH[s.type];
      const d = haversineM(s.pos, target);
      const step = (kmh / 3.6) * dt;
      s.hdg = bearingDeg(s.pos, target);
      s.pos = step >= d ? target : destination(s.pos, s.hdg, step);
      if (step >= d) m.toB = !m.toB;
      s.spd = kmh;
      s.status = "moving";
      this.drainAir(s, dt);
    } else if (m.kind === "river") {
      const kmh = UAV_SPEED_KMH[s.type];
      const total = m.cum.at(-1)!;
      m.progressM += (m.forward ? 1 : -1) * (kmh / 3.6) * dt;
      if (m.progressM >= total) { m.progressM = total; m.forward = false; }
      if (m.progressM <= 0) { m.progressM = 0; m.forward = true; }
      const i = segmentAt(m.cum, m.progressM);
      const a = m.path[i], b = m.path[i + 1] ?? a;
      s.pos = lerp(a, b, (m.progressM - m.cum[i]) / (m.cum[i + 1] - m.cum[i] || 1));
      s.hdg = m.forward ? bearingDeg(a, b) : bearingDeg(b, a);
      s.spd = kmh;
      s.status = "moving";
      this.drainAir(s, dt);
    } else if (m.kind === "orbit") {
      const kmh = UAV_SPEED_KMH[s.type];
      m.angle = (m.angle + ((kmh / 3.6) * dt / m.radiusM) * (180 / Math.PI)) % 360;
      s.pos = destination(m.center, m.angle, m.radiusM);
      s.hdg = (m.angle + 90) % 360;
      s.spd = kmh;
      s.status = "orbiting";
      this.drainAir(s, dt);
    } else {
      s.spd = 0;
      s.status = "holding";
    }
  }

  private drainAir(s: VehicleState, dt: number) {
    s.energy = Math.max(0, s.energy - (dt / 60) * UAV_ENERGY_PER_MIN[s.type]);
  }

  /** Link quality to the FSP: direct, or through the best relay-capable aircraft. */
  private updateLinks(): void {
    const fsp = this.scenario.sites.find((x) => x.kind === "forward_support_point")!.pos;
    const q = (d: number, range: number) => Math.max(0, Math.min(1, 1 - (d / range) ** 2));
    const relays = this.vehicles.filter((v) => v.spec.type === "uav.multirotor" && v.state.status !== "lost");
    for (const v of this.relaysFirst()) {
      const s = v.state;
      const air = isAir(s.type);
      const direct = q(haversineM(s.pos, fsp), air ? RANGE_AIR_M : RANGE_GROUND_M);
      let best = direct;
      let via: string | null = "FSP";
      let to: LonLat | null = fsp;
      if (!air) {
        for (const r of relays) {
          const hop = Math.min(r.state.link, q(haversineM(s.pos, r.state.pos), RANGE_GROUND_M * 1.5));
          if (hop > best) { best = hop; via = r.spec.id; to = r.state.pos; }
        }
      }
      if (best <= 0) { via = null; to = null; }
      s.link = Math.round(best * 100) / 100;
      s.linkVia = via;
      s.linkTo = to;
    }
  }

  private relaysFirst(): Vehicle[] {
    return [...this.vehicles].sort((a, b) => Number(b.spec.type !== "ugv.tracked") - Number(a.spec.type !== "ugv.tracked"));
  }

  snapshot(): VehicleState[] {
    return this.vehicles.map((v) => ({ ...v.state, pos: [round6(v.state.pos[0]), round6(v.state.pos[1])] }));
  }

  private routeElev = new WeakMap<Route, RoutePath>();
  routes(): Record<string, RoutePath> {
    const out: Record<string, RoutePath> = {};
    for (const v of this.vehicles) {
      if (v.mode.kind === "river") {
        out[v.spec.id] = v.mode.path.map(([lon, lat]) => [lon, lat, Math.round(this.dem.elevation([lon, lat]) * 10) / 10]);
        continue;
      }
      if (v.mode.kind !== "drive") continue;
      const r = v.mode.route;
      let p = this.routeElev.get(r);
      if (!p) {
        p = r.path.map(([lon, lat]) => [lon, lat, Math.round(this.dem.elevation([lon, lat]) * 10) / 10] as [number, number, number]);
        this.routeElev.set(r, p);
      }
      out[v.spec.id] = p;
    }
    return out;
  }
}

/** Sub-path of a polyline between two distances (km) from its start. */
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

/** Index i such that cum[i] <= x < cum[i+1] (binary search). */
function segmentAt(cum: number[], x: number): number {
  let lo = 0, hi = cum.length - 2;
  if (x >= cum[hi]) return Math.max(0, hi);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= x) lo = mid; else hi = mid - 1;
  }
  return lo;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
