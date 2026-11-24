import { forward } from "mgrs";
import type { LonLat, VehicleType } from "@shepherd/shared";

/** MGRS at 10 m precision, grouped: "35U LA 1234 5678" */
export function mgrs(p: LonLat): string {
  try {
    const s = forward(p, 4);
    const m = s.match(/^(\d{1,2}[A-Z])([A-Z]{2})(\d{4})(\d{4})$/);
    return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : s;
  } catch {
    return "—";
  }
}

export const latLon = (p: LonLat) => `${p[1].toFixed(5)}°N ${p[0].toFixed(5)}°E`;

export const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

export function duration(s: number): string {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
}

const CARD = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const cardinal = (deg: number) => CARD[Math.round(deg / 45) % 8];
export const hdg3 = (deg: number) => String(Math.round(deg) % 360).padStart(3, "0");

export const TYPE_LABEL: Record<VehicleType, string> = {
  "ugv.tracked": "Tracked UGV",
  "uav.vtol": "VTOL UAV",
  "uav.multirotor": "Relay multirotor",
  "usv.surface": "Unmanned surface vessel",
};

export function level(x: number, warn: number, crit: number): "ok" | "warn" | "crit" {
  return x < crit ? "crit" : x < warn ? "warn" : "ok";
}
