import { z } from "zod";
import type { LonLat } from "./geo";

// ---------------------------------------------------------------- scenario file
const lonLat = z.tuple([z.number(), z.number()]);

export const VehicleType = z.enum(["ugv.tracked", "uav.vtol", "uav.multirotor"]);
export type VehicleType = z.infer<typeof VehicleType>;

export const Capability = z.enum(["cargo", "recon.eo_ir", "relay"]);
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
      z.object({ kind: z.literal("hold") }),
    ])
    .default({ kind: "hold" }),
});
export type VehicleSpec = z.infer<typeof VehicleSpecSchema>;

export const ScenarioSchema = z.object({
  schema: z.literal("shepherd.scenario/v1"),
  id: z.string(),
  name: z.string(),
  /** ISO local start time */
  start: z.string(),
  seed: z.number(),
  sites: z.array(SiteSchema),
  vehicles: z.array(VehicleSpecSchema),
});
export type Scenario = z.infer<typeof ScenarioSchema>;

// ---------------------------------------------------------------- runtime state
export type VehicleStatus = "moving" | "holding" | "orbiting" | "arrived" | "lost";

export interface VehicleState {
  id: string;
  type: VehicleType;
  pos: LonLat;
  /** metres above ground */
  alt: number;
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
}

// ---------------------------------------------------------------- wire protocol
export type ServerMessage =
  | {
      type: "init";
      scenario: { id: string; name: string; start: string };
      sites: Site[];
      /** planned route per vehicle */
      routes: Record<string, LonLat[]>;
    }
  | { type: "tick"; t: number; speed: number; vehicles: VehicleState[] }
  | { type: "routes"; routes: Record<string, LonLat[]> };

export type ClientMessage = { type: "setSpeed"; speed: number } | { type: "reset" };
