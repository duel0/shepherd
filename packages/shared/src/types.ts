import { z } from "zod";
import type { LonLat } from "./geo";

// ---------------------------------------------------------------- scenario file
const lonLat = z.tuple([z.number(), z.number()]);

export const VehicleType = z.enum(["ugv.tracked", "uav.vtol", "uav.multirotor", "usv.surface"]);
export const isAir = (t: VehicleType) => t.startsWith("uav");
export type VehicleType = z.infer<typeof VehicleType>;

export const Capability = z.enum(["cargo", "recon.eo_ir", "recon.radar", "relay"]);
export type Capability = z.infer<typeof Capability>;

export const SiteSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["forward_support_point", "company_position", "platoon_position"]),
  pos: lonLat,
});
export type Site = z.infer<typeof SiteSchema>;

export const VehicleSpecSchema = z.object({
  id: z.string(),
  type: VehicleType,
  capabilities: z.array(Capability),
  pos: lonLat,
  /** 0..1 */
  energy: z.number().min(0).max(1),
  payload: z.object({ kind: z.string(), kg: z.number() }).optional(),
  /** initial order */
  order: z
    .discriminatedUnion("kind", [
      /** startKm: how far along the route the vehicle already is at scenario start */
      z.object({ kind: z.literal("drive"), to: z.string(), startKm: z.number().default(0) }),
      z.object({ kind: z.literal("patrol"), between: z.tuple([z.string(), z.string()]) }),
      z.object({ kind: z.literal("orbit"), at: lonLat, radiusM: z.number() }),
      /** surface vessels: patrol back and forth along a waterway between two km marks */
      z.object({ kind: z.literal("river"), waterway: z.string(), fromKm: z.number(), toKm: z.number() }),
      z.object({ kind: z.literal("hold") }),
    ])
    .default({ kind: "hold" }),
});
export type VehicleSpec = z.infer<typeof VehicleSpecSchema>;

export const GraphicsSchema = z.object({
  /** named routes computed on the road network: main / alternate supply routes */
  routes: z.array(z.object({ name: z.string(), kind: z.enum(["MSR", "ASR"]), from: z.string(), to: z.string() })).default([]),
  phaseLines: z.array(z.object({ name: z.string(), path: z.array(lonLat) })).default([]),
  /** checkpoint spacing along each MSR, km */
  checkpointEveryKm: z.number().default(6),
});

export const ScenarioSchema = z.object({
  schema: z.literal("shepherd.scenario/v1"),
  id: z.string(),
  name: z.string(),
  /** ISO local start time */
  start: z.string(),
  seed: z.number(),
  sites: z.array(SiteSchema),
  vehicles: z.array(VehicleSpecSchema),
  graphics: GraphicsSchema.optional(),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

// ---------------------------------------------------------------- runtime state
export type VehicleStatus =
  | "moving" | "holding" | "orbiting" | "arrived"
  | "rtb" // returning to base (failsafe or order)
  | "landed" // aircraft on the ground at base
  | "lost-link" // lost-link behaviour: holding position until the link returns
  | "stranded" // surface vehicle with a depleted battery
  | "down" // aircraft forced landing / crashed
  | "lost";

/** Inertial measurement unit: attitude in degrees, rates in deg/s, acceleration in g. */
export interface Imu { roll: number; pitch: number; yawRate: number; ax: number; ay: number; az: number }
export interface Gnss { fix: "3D" | "2D" | "NONE"; sats: number; hdop: number }
export interface Power { voltage: number; current: number; tempC: number }

export interface VehicleState {
  id: string;
  type: VehicleType;
  pos: LonLat;
  /** metres above ground */
  alt: number;
  /** metres above sea level */
  altMsl: number;
  /** terrain elevation under the vehicle, m MSL */
  ground: number;
  /** vertical speed, m/s */
  vs: number;
  imu: Imu;
  gnss: Gnss;
  power: Power;
  /** received signal strength, dBm */
  rssi: number;
  /** degrees, 0 = north */
  hdg: number;
  /** km/h */
  spd: number;
  /** 0..1 */
  energy: number;
  /** 0..1 link quality to the FSP */
  link: number;
  /** id of the node carrying the link: "FSP" or a relay callsign; null when no link */
  linkVia: string | null;
  /** position of that node, for drawing the link */
  linkTo: LonLat | null;
  /** drive orders only: distance and time left */
  remainingM?: number;
  etaS?: number;
  status: VehicleStatus;
  /** human-readable current order, e.g. "→ COY2" */
  order: string;
  payload?: { kind: string; kg: number };
  /** false when the FSP is no longer receiving telemetry: all other fields are the last report */
  contact: boolean;
  /** sim time (s) of the last telemetry received */
  lastContact: number;
}

export type Severity = "info" | "warn" | "crit";
export interface SimEvent {
  id: number;
  /** sim time, seconds since scenario start */
  t: number;
  vehicle: string;
  severity: Severity;
  code: "battery-low" | "battery-critical" | "failsafe-rtb" | "battery-depleted" | "forced-landing" | "link-lost" | "link-restored" | "landed" | "arrived";
  text: string;
}

/** APP-6 control measures sent to the client. */
export interface TacticalGraphics {
  border: LonLat[];
  flot: LonLat[];
  routes: { name: string; kind: "MSR" | "ASR"; path: LonLat[] }[];
  phaseLines: { name: string; path: LonLat[] }[];
  checkpoints: { name: string; pos: LonLat }[];
}

// ---------------------------------------------------------------- wire protocol
export type RoutePath = [number, number, number][];
export type ServerMessage =
  | {
      type: "init";
      scenario: { id: string; name: string; start: string };
      sites: Site[];
      /** planned route per vehicle: [lon, lat, elevation m MSL] */
      routes: Record<string, RoutePath>;
      /** waterway centrelines (rivers) for drawing water */
      waterways: Record<string, LonLat[]>;
      /** recent events, oldest first */
      events: SimEvent[];
      graphics: TacticalGraphics;
    }
  | { type: "tick"; t: number; speed: number; vehicles: VehicleState[] }
  | { type: "events"; events: SimEvent[] }
  | { type: "routes"; routes: Record<string, RoutePath> };

export type ClientMessage = { type: "setSpeed"; speed: number } | { type: "reset" };
