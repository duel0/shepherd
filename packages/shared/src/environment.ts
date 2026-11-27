// Environment model: weather, road conditions and river currents, and how they change what vehicles can do.
// The simulation holds the truth; the operator and the planner see what has been forecast or reported
// (see Simulation.knownEnvironment), so a sudden storm or a cratered road is a real surprise to plan around.
import type { LonLat } from "./geo";
import { haversineM, ROUGH_ENERGY, ROUGH_SPEED, type Roughness } from "./geo";
import type { VehicleProfile } from "./profile";

/** Weather over the whole map (no center) or inside a circle. Later cells override earlier ones where they overlap. */
export interface WeatherCell {
  id: string;
  name: string;
  center?: LonLat;
  radiusM?: number;
  /** mean wind speed, km/h */
  windKmh: number;
  /** direction the wind blows FROM, degrees (meteorological convention, 0 = north) */
  windFromDeg: number;
  /** 0 none · 1 light · 2 heavy (heavy rain turns unpaved roads to mud) */
  rain: 0 | 1 | 2;
  /** fog: daylight cameras degrade; infrared still works but the sensor footprint narrows */
  fog: boolean;
  /** air temperature, °C (below 0 the batteries lose capacity) */
  temperatureC: number;
}

/** A stretch of road made rough (debris, flooding) or blocked (crater, bridge out) inside a circle. */
export interface RoadCondition {
  id: string;
  name: string;
  center: LonLat;
  radiusM: number;
  condition: "rough" | "blocked";
  /** sim time it appeared (a recon pass after this reveals it) */
  since?: number;
}

/** River current along a waterway, positive = flowing in the direction the waterway's geometry is drawn. */
export interface RiverState {
  waterway: string;
  currentKmh: number;
}

export interface Environment {
  weather: WeatherCell[];
  roads: RoadCondition[];
  rivers: RiverState[];
}

/** Calm November night in southern Lithuania: the storyline's default. */
export const CALM_WEATHER: WeatherCell = { id: "WX-0", name: "Forecast", windKmh: 12, windFromDeg: 240, rain: 0, fog: false, temperatureC: 2 };
export const defaultEnvironment = (): Environment => ({ weather: [{ ...CALM_WEATHER }], roads: [], rivers: [{ waterway: "merkys", currentKmh: 2 }] });

const inside = (pos: LonLat, c: { center?: LonLat; radiusM?: number }) => !c.center || haversineM(pos, c.center) <= (c.radiusM ?? 0);

/** The weather at a point: the whole-map cell, overridden by any area cells that contain the point. */
export function weatherAt(env: Environment, pos: LonLat): WeatherCell {
  let w = env.weather.find((c) => !c.center) ?? CALM_WEATHER;
  for (const c of env.weather) if (c.center && inside(pos, c)) w = c;
  return w;
}

export interface RoadEffect {
  /** roughness after weather and conditions (0–3) */
  roughness: Roughness;
  blocked: boolean;
  /** speed multiplier relative to the road's normal surface (≤ 1) */
  speedFactor: number;
  /** energy multiplier vs a smooth road (≥ 1) */
  energyFactor: number;
  /** plain-language reason when conditions make it worse than normal, e.g. "mud after heavy rain" */
  note?: string;
  /** id of the road condition causing it, if any */
  conditionId?: string;
}

/** What weather and road conditions do to a road segment whose normal surface is `base`, at point `mid`. */
export function roadEffect(env: Environment, base: Roughness, mid: LonLat): RoadEffect {
  let r: number = base;
  let note: string | undefined;
  let conditionId: string | undefined;
  const wx = weatherAt(env, mid);
  if (wx.rain === 2 && base >= 1) { r += 1; note = "mud after heavy rain"; }
  else if (wx.rain === 1 && base >= 2) { r += 1; note = "slippery after rain"; }
  let blocked = false;
  for (const c of env.roads) if (inside(mid, c)) {
    conditionId = c.id;
    if (c.condition === "blocked") { blocked = true; note = `road blocked (${c.name})`; }
    else { r = Math.max(r, 3); note = `damaged road (${c.name})`; }
  }
  const roughness = Math.min(3, r) as Roughness;
  return {
    roughness, blocked, note, conditionId,
    speedFactor: blocked ? 0 : ROUGH_SPEED[roughness] / ROUGH_SPEED[base],
    energyFactor: ROUGH_ENERGY[roughness],
  };
}

/** Battery capacity effect of cold: below 0 °C each degree costs ~1.2 % more energy for the same work. */
export const coldFactor = (temperatureC: number) => (temperatureC < 0 ? 1 + 0.012 * -temperatureC : 1);

export interface AirEffect {
  /** speed over ground along `headingDeg`, km/h */
  groundKmh: number;
  /** energy multiplier (wind and cold) */
  energyFactor: number;
  /** wind above the aircraft's limit: it must not fly */
  grounded: boolean;
}

/** Wind and cold on an aircraft flying `headingDeg` (degrees, 0 = north). */
export function airEffect(p: VehicleProfile, wx: WeatherCell, headingDeg: number): AirEffect {
  const windTo = (wx.windFromDeg + 180) % 360;
  const along = wx.windKmh * Math.cos(((headingDeg - windTo) * Math.PI) / 180);
  return {
    groundKmh: Math.max(p.cruiseKmh * 0.3, p.cruiseKmh + along),
    energyFactor: (1 + 0.5 * (wx.windKmh / p.cruiseKmh)) * coldFactor(wx.temperatureC),
    grounded: p.maxWindKmh > 0 && wx.windKmh > p.maxWindKmh,
  };
}

/** Boat speed over ground on a river: cruise speed plus the current when going downstream, minus it upstream. */
export const riverKmh = (p: VehicleProfile, currentKmh: number, downstream: boolean) =>
  Math.max(2, p.cruiseKmh + (downstream ? currentKmh : -currentKmh));

/** Sensor footprint multiplier: fog narrows what a camera can usefully see. */
export const sensorFactor = (wx: WeatherCell) => (wx.fog ? 0.35 : 1);

/** One-line description of a weather cell, for events and cards. */
export function describeWeather(w: WeatherCell): string {
  const parts = [`wind ${Math.round(w.windKmh)} km/h`];
  if (w.rain) parts.push(w.rain === 2 ? "heavy rain" : "light rain");
  if (w.fog) parts.push("fog");
  parts.push(`${Math.round(w.temperatureC)} °C`);
  return parts.join(", ");
}
