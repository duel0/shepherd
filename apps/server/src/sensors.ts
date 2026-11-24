// Synthetic onboard sensors: altitude (terrain-aware), IMU attitude and rates, GNSS
// quality, battery electrics and RSSI. Noise is deterministic (sum of sines keyed on
// vehicle id and sim time) so every run of the scenario produces the same telemetry.
import { destination, isAir, type VehicleState } from "@shepherd/shared";
import type { Dem } from "./dem";

const G = 9.81;
/** Cruise altitude above sea level (UAVs hold MSL; AGL varies with terrain). */
export const CRUISE_MSL: Record<string, number> = { "uav.vtol": 450, "uav.multirotor": 320 };

export interface Prev { hdg: number; spd: number; altMsl: number }

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7);
/** Smooth deterministic noise in [-1, 1]. */
function noise(t: number, k: number): number {
  return 0.5 * Math.sin(t * 1.7 + k) + 0.3 * Math.sin(t * 3.1 + 2.3 * k) + 0.2 * Math.sin(t * 7.3 + 4.1 * k);
}
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const wrap180 = (d: number) => ((d + 540) % 360) - 180;

export function updateSensors(s: VehicleState, prev: Prev, dt: number, t: number, dem: Dem): void {
  const k = hash(s.id);
  const ground = elevationOr(dem, s.pos, prev.altMsl);
  const grounded = s.status === "down" || s.status === "landed";
  const air = isAir(s.type) && !grounded;
  const moving = s.spd > 0.1;
  const v = s.spd / 3.6; // m/s

  // Altitude: aircraft hold their cruise MSL; surface vehicles sit on the terrain.
  const altMsl = air ? CRUISE_MSL[s.type] + 2.5 * noise(t * 0.3, k) : ground + 0.8;
  const boat = s.type === "usv.surface";
  s.ground = round(ground);
  s.altMsl = round(altMsl);
  s.alt = Math.round(altMsl - ground - (air ? 0 : 0.8));
  s.vs = dt > 0 ? round((altMsl - prev.altMsl) / dt, 2) : 0;

  // Attitude.
  const yawRate = dt > 0 ? wrap180(s.hdg - prev.hdg) / dt : 0;
  let roll: number, pitch: number;
  if (air) {
    // Coordinated-turn bank angle plus light turbulence.
    const bank = (Math.atan((v * (yawRate * Math.PI) / 180) / G) * 180) / Math.PI;
    roll = bank + 1.2 * noise(t * 1.3, k + 1);
    pitch = (s.type === "uav.vtol" ? 2.5 : -4) + 0.8 * noise(t * 1.1, k + 2); // multirotors fly nose-down
  } else {
    // Ground: attitude follows the terrain slope; tracks add vibration when moving.
    const ahead = elevationOr(dem, destination(s.pos, s.hdg, 8), ground);
    const behind = elevationOr(dem, destination(s.pos, s.hdg + 180, 8), ground);
    const right = elevationOr(dem, destination(s.pos, s.hdg + 90, 4), ground);
    const left = elevationOr(dem, destination(s.pos, s.hdg - 90, 4), ground);
    const vib = moving ? 0.25 + v * 0.06 : 0.02;
    pitch = (Math.atan((ahead - behind) / 16) * 180) / Math.PI + vib * noise(t * 9, k + 3);
    roll = (Math.atan((left - right) / 8) * 180) / Math.PI + vib * noise(t * 11, k + 4);
    if (boat) {
      // On water: planing trim (bow up with speed) and a slow wave roll instead of terrain slope.
      pitch = 1.5 + v * 0.35 + 0.8 * noise(t * 0.9, k + 3);
      roll = 2.5 * noise(t * 0.6, k + 4);
    }
  }
  const accelFwd = dt > 0 ? (v - prev.spd / 3.6) / dt / G : 0;
  s.imu = {
    roll: round(roll),
    pitch: round(pitch),
    yawRate: round(yawRate),
    ax: round(accelFwd + 0.01 * noise(t * 13, k), 2),
    ay: round((v * (yawRate * Math.PI) / 180) / G + 0.01 * noise(t * 17, k + 5), 2),
    az: round(1 / Math.cos((roll * Math.PI) / 180) + (moving ? 0.03 : 0.005) * noise(t * 19, k + 6), 2),
  };

  // GNSS (jamming will degrade this later).
  s.gnss = { fix: "3D", sats: 13 + Math.round(2 * noise(t * 0.05, k + 7)), hdop: round(0.8 + 0.1 * noise(t * 0.07, k + 8), 2) };
  if (s.faults.includes("gnss")) {
    s.gnss = { fix: "NONE", sats: 0, hdop: 99 };
  } else if (s.jammed) {
    // Jamming: few satellites tracked, poor geometry, frequent 2D-only fixes.
    s.gnss = { fix: noise(t * 0.2, k + 11) > 0.3 ? "NONE" : "2D", sats: 3 + Math.round(1.5 + 1.5 * noise(t * 0.3, k + 12)), hdop: round(5 + 3 * Math.abs(noise(t * 0.25, k + 13)), 1) };
  }

  // Battery electrics from state of charge and load.
  const soc = s.energy;
  if (s.type === "ugv.tracked" || s.type === "usv.surface") {
    const voltage = 44 + 10 * soc; // 48 V LiFePO4 pack
    const slopeLoad = Math.max(0, s.imu.pitch) * 6;
    const current = moving ? 35 + v * 6 + slopeLoad : 3;
    s.power = { voltage: round(voltage - current * 0.01), current: round(current + 2 * noise(t * 2, k + 9)), tempC: round(22 + current * 0.18 + noise(t * 0.1, k)) };
  } else {
    const voltage = 19.8 + 5.4 * soc; // 6S Li-ion
    const current = s.type === "uav.vtol" ? 16 + 2 * Math.abs(s.imu.roll) * 0.2 : 32;
    s.power = { voltage: round(voltage - current * 0.02), current: round(current + 1.5 * noise(t * 2.5, k + 9)), tempC: round(18 + current * 0.5 + noise(t * 0.1, k)) };
  }

  // Received signal strength from link quality.
  s.rssi = Math.round(-48 - (1 - s.link) * 57 + 2 * noise(t * 0.8, k + 10));

  prev.hdg = s.hdg;
  prev.spd = s.spd;
  prev.altMsl = altMsl;
}

function elevationOr(dem: Dem, p: [number, number], fallback: number): number {
  const e = dem.elevation(p);
  return Number.isFinite(e) ? e : fallback;
}
