// Vehicle planning profile: the fixed per-vehicle numbers the simulation and the planner use.
// Every field has a per-type default (the values SHEPHERD used before profiles existed), and any
// vehicle can override any field in the scenario JSON. Field table and units: SPEC.md, "Vehicle planning profile".
import type { VehicleType } from "./types";

export interface VehicleProfile {
  /** maximum payload, kg (0 = carries nothing) */
  capacityKg: number;
  /** cargo kinds it may carry (empty = none); e.g. only some UGVs carry medical or fuel */
  cargoKinds: string[];
  /** cruise speed on the best surface, km/h. UGVs scale the per-road-class speeds by cruiseKmh / 20 */
  cruiseKmh: number;
  /** energy per km travelled, fraction of a full battery (ground and surface vehicles; 0 = not distance-based) */
  energyPerKm: number;
  /** energy per minute of operation, fraction of a full battery (aircraft and boats; 0 = not time-based) */
  energyPerMin: number;
  /** radio range to a ground station (the FSP), metres */
  radioRangeM: number;
  /** relay aircraft only: range to the ground units it relays for, metres (0 = cannot relay) */
  relayRangeM: number;
  /** site id where it returns, reloads and recharges */
  homeBase: string;
  /** sensor footprint width for recon / search, metres (0 = no imaging sensor) */
  sensorSwathM: number;
  /** aircraft: highest mean wind it may fly in, km/h (0 = no limit) */
  maxWindKmh: number;
  /** speed lost at full load: 0.15 = 15 % slower carrying capacityKg (linear in between) */
  loadSpeedPenalty: number;
  /** extra energy at full load: 0.2 = 20 % more per km carrying capacityKg (linear in between) */
  loadEnergyPenalty: number;
}

const ALL_CARGO = ["ammo", "water", "batteries", "medical", "fuel", "food"];

/** Per-type defaults. Changing these changes every vehicle of that type that doesn't override the field. */
export const PROFILE_DEFAULTS: Record<VehicleType, VehicleProfile> = {
  "ugv.tracked": {
    capacityKg: 800, cargoKinds: ALL_CARGO, cruiseKmh: 20, energyPerKm: 0.01, energyPerMin: 0,
    radioRangeM: 12_000, relayRangeM: 0, homeBase: "FSP", sensorSwathM: 0, maxWindKmh: 0, loadSpeedPenalty: 0.15, loadEnergyPenalty: 0.2,
  },
  "uav.vtol": {
    capacityKg: 0, cargoKinds: [], cruiseKmh: 60, energyPerKm: 0, energyPerMin: 1 / 90,
    radioRangeM: 30_000, relayRangeM: 18_000, homeBase: "FSP", sensorSwathM: 1_500, maxWindKmh: 55, loadSpeedPenalty: 0, loadEnergyPenalty: 0,
  },
  "uav.multirotor": {
    capacityKg: 0, cargoKinds: [], cruiseKmh: 40, energyPerKm: 0, energyPerMin: 1 / 90,
    radioRangeM: 30_000, relayRangeM: 18_000, homeBase: "FSP", sensorSwathM: 800, maxWindKmh: 40, loadSpeedPenalty: 0, loadEnergyPenalty: 0,
  },
  "usv.surface": {
    capacityKg: 0, cargoKinds: [], cruiseKmh: 18, energyPerKm: 0, energyPerMin: 1 / 240,
    radioRangeM: 12_000, relayRangeM: 18_000, homeBase: "FSP", sensorSwathM: 3_000, maxWindKmh: 0, loadSpeedPenalty: 0, loadEnergyPenalty: 0,
  },
};

/** The overridable fields as they appear on a vehicle in the scenario JSON. */
export type ProfileOverrides = Partial<VehicleProfile>;

/** Resolve a vehicle's profile: its scenario overrides on top of the per-type defaults. */
export function profileOf(type: VehicleType, overrides: ProfileOverrides = {}): VehicleProfile {
  const base = PROFILE_DEFAULTS[type];
  const out = { ...base };
  for (const k of Object.keys(base) as (keyof VehicleProfile)[]) {
    const v = overrides[k];
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Fraction of capacity in use (0..1); 0 for vehicles that carry nothing. */
export function loadFraction(p: VehicleProfile, payloadKg = 0): number {
  return p.capacityKg > 0 ? Math.max(0, Math.min(1, payloadKg / p.capacityKg)) : 0;
}

/** Multiplier on speed for the current load (1 = unloaded). */
export const loadSpeedFactor = (p: VehicleProfile, payloadKg = 0) => 1 - p.loadSpeedPenalty * loadFraction(p, payloadKg);

/** Multiplier on energy use for the current load (1 = unloaded). */
export const loadEnergyFactor = (p: VehicleProfile, payloadKg = 0) => 1 + p.loadEnergyPenalty * loadFraction(p, payloadKg);

/** UGV speed on a road segment whose class speed (for a 20 km/h reference vehicle) is `classKmh`. */
export const groundKmh = (p: VehicleProfile, classKmh: number, payloadKg = 0) => classKmh * (p.cruiseKmh / 20) * loadSpeedFactor(p, payloadKg);

/** Energy for a ground or surface vehicle to travel `m` metres with the given payload. */
export const energyForMetres = (p: VehicleProfile, m: number, payloadKg = 0) => (m / 1000) * p.energyPerKm * loadEnergyFactor(p, payloadKg);

/** Energy for `minutes` of operation (aircraft, boats). */
export const energyForMinutes = (p: VehicleProfile, minutes: number) => minutes * p.energyPerMin;

/** The cargo on board covers a task: same kind and at least the requested quantity. */
export function carries(payload: { kind: string; kg: number } | undefined, cargo: { kind: string; kg: number } | undefined): boolean {
  return !!payload && !!cargo && payload.kind === cargo.kind && payload.kg >= cargo.kg;
}

/** Why a vehicle can't take a load at all (capacity or equipment), or null if it can. */
export function cannotCarry(p: VehicleProfile, cargo: { kind: string; kg: number } | undefined): string | null {
  if (!cargo) return null;
  if (!p.cargoKinds.includes(cargo.kind)) return `not equipped for ${cargo.kind}`;
  if (cargo.kg > p.capacityKg) return `can carry ${p.capacityKg} kg, needs ${cargo.kg} kg`;
  return null;
}
