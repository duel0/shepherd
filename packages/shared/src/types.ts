import { z } from "zod";
import type { Environment } from "./environment";
import type { LonLat } from "./geo";

// ---------------------------------------------------------------- scenario file
const lonLat = z.tuple([z.number(), z.number()]);

export const VehicleType = z.enum(["ugv.tracked", "uav.vtol", "uav.multirotor", "usv.surface"]);
export const isAir = (t: VehicleType) => t.startsWith("uav");
export type VehicleType = z.infer<typeof VehicleType>;

export const Capability = z.enum(["cargo", "recon.eo_ir", "recon.radar", "relay", "search"]);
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
  // ---- vehicle planning profile: optional overrides of the per-type defaults (profile.ts, SPEC.md)
  capacityKg: z.number().min(0).optional(),
  cargoKinds: z.array(z.string()).optional(),
  cruiseKmh: z.number().positive().optional(),
  energyPerKm: z.number().min(0).optional(),
  energyPerMin: z.number().min(0).optional(),
  radioRangeM: z.number().positive().optional(),
  relayRangeM: z.number().min(0).optional(),
  homeBase: z.string().optional(),
  sensorSwathM: z.number().min(0).optional(),
  maxWindKmh: z.number().min(0).optional(),
  loadSpeedPenalty: z.number().min(0).max(0.9).optional(),
  loadEnergyPenalty: z.number().min(0).optional(),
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

/** "HH:MM" local scenario clock */
const clock = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);

export const TaskSpecSchema = z.object({
  id: z.string(),
  type: z.literal("deliver"),
  label: z.string(),
  cargo: z.object({ kind: z.string(), kg: z.number() }),
  from: z.string(),
  to: z.string(),
  /** 1 = life-saving … 4 = routine */
  priority: z.number().int().min(1).max(4),
  deadline: clock.optional(),
});
export type TaskSpec = z.infer<typeof TaskSpecSchema>;

export const ZoneSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.literal("jamming"),
  center: lonLat,
  radiusM: z.number(),
  effects: z.array(z.enum(["gnss", "radio"])),
  active: z.boolean().default(false),
});
export type ZoneSpec = z.infer<typeof ZoneSchema>;

export const ScriptEventSchema = z.discriminatedUnion("kind", [
  z.object({ at: clock, kind: z.literal("battery-fault"), vehicle: z.string(), energy: z.number(), note: z.string() }),
  z.object({ at: clock, kind: z.literal("jamming"), zone: z.string(), active: z.boolean() }),
  z.object({ at: clock, kind: z.literal("new-task"), task: TaskSpecSchema, from: z.string() }),
]);
export type ScriptEvent = z.infer<typeof ScriptEventSchema>;

/**
 * How plans are ranked (configurable per scenario). Plans are compared component by component, in `order`:
 *  - "deadlines": primary objectives (tasks with priority ≤ primaryMaxPriority) that miss their deadline or go unserved
 *  - "value": value of tasks left unserved or dropped (taskValue by priority; relayValuePerUnit per unit left out of contact)
 *  - "cost": priority-weighted travel time, lateness, energy risk and plan changes (the old single cost)
 * A component left out of `order` is ignored. E.g. a game that only rewards speed: ["cost"].
 */
export const ObjectiveSchema = z.object({
  order: z.array(z.enum(["deadlines", "value", "cost"])).min(1).default(["deadlines", "value", "cost"]),
  primaryMaxPriority: z.number().int().min(1).max(4).default(1),
  taskValue: z.record(z.string(), z.number().min(0)).default({ "1": 100, "2": 40, "3": 10, "4": 4 }),
  relayValuePerUnit: z.number().min(0).default(30),
});
export type Objective = z.infer<typeof ObjectiveSchema>;
export const DEFAULT_OBJECTIVE: Objective = ObjectiveSchema.parse({});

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
  zones: z.array(ZoneSchema).default([]),
  script: z.array(ScriptEventSchema).default([]),
  /** how plans are ranked; omitted = DEFAULT_OBJECTIVE */
  objective: ObjectiveSchema.optional(),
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
  /** inside an active jamming zone */
  jammed: boolean;
  /** task currently assigned */
  taskId: string | null;
  /** sim time this vehicle will be free of its current one-off job (now if idle; undefined while on a continuous job) */
  availableAt?: number;
  /** subsystems with an injected fault (shown red on the twin) */
  faults: Fault[];
  activity?: "load" | "unload";
  activityUntilT?: number;
}

export type Fault = "battery" | "radio" | "motor" | "sensor" | "gnss";

/** Instructor fault injection: on a vehicle, on an area, or a new request. */
export type Injection =
  | { kind: "battery"; vehicle: string; energy: number }
  | { kind: "motor" | "sensor" | "radio" | "gnss" | "destroyed" | "repair"; vehicle: string }
  | { kind: "jamming"; center: LonLat; radiusM: number; effects: ("gnss" | "radio")[]; name?: string }
  | { kind: "stop-jamming"; zone: string }
  | { kind: "request"; to: string; priority: number; cargo: { kind: string; kg: number }; label: string }
  /** weather over the whole map (no center) or an area; omitted fields keep their current value */
  | { kind: "weather"; name?: string; center?: LonLat; radiusM?: number; windKmh?: number; windFromDeg?: number; rain?: 0 | 1 | 2; fog?: boolean; temperatureC?: number }
  | { kind: "clear-weather"; id: string }
  | { kind: "river-current"; waterway: string; currentKmh: number }
  | { kind: "road-condition"; center: LonLat; radiusM: number; condition: "rough" | "blocked"; name?: string }
  | { kind: "clear-road-condition"; id: string }
  /** a new search task: sweep an area (e.g. a downed crew, a missing patrol) */
  | { kind: "search-request"; center: LonLat; radiusM: number; priority: number; label?: string };

// ---------------------------------------------------------------- tasks & planning
export type TaskType = "deliver" | "recon" | "relay" | "patrol" | "search";
export type TaskStatus = "pending" | "assigned" | "done" | "failed";

export interface Task {
  id: string;
  type: TaskType;
  label: string;
  priority: number;
  status: TaskStatus;
  assignee: string | null;
  cargo?: { kind: string; kg: number };
  /** site ids */
  from?: string;
  to?: string;
  /** deadline, sim seconds */
  deadline?: number;
  createdT: number;
  doneT?: number;
  /** how the task is judged complete */
  completion: string;
  /** who asked for it */
  requester?: string;
  /** why it lost its vehicle, if it did */
  note?: string;
  /** search tasks: the area to sweep */
  area?: { center: LonLat; radiusM: number };
  /** search tasks: fraction of the area seen so far (0–1); done at SEARCH_DONE */
  coverage?: number;
}

export interface Zone extends ZoneSpec {}

export interface Reason { label: string; value: string; tone?: "ok" | "warn" | "crit" }
/** One component of a candidate's cost (minutes-equivalent), so the operator sees why it won or lost. */
export interface CostPart { label: string; value: number }
/** A phase of what a vehicle will do, relative to the decision time. */
export interface Phase { label: string; startS: number; endS: number; kind: "drive" | "load" | "unload" | "fly" | "orbit" | "wait" | "scan" }

export interface Alternative {
  vehicle: string; value: string; note: string; feasible: boolean;
  /** consequences for the WHOLE plan if this alternative were chosen (re-planned with it enforced) */
  whatIf?: string;
  /** its route, so the map can preview it */
  path?: LonLat[];
  etaS?: number;
  cost?: number;
  breakdown?: CostPart[];
}

export type ChangeKind = "rtb" | "assign" | "relay" | "recon" | "recovery" | "search";
export type ChangeStatus = "pending" | "approved" | "rejected" | "overridden" | "superseded";

export interface Change {
  /** Explicit prerequisites, evaluated before dispatch in multi-operator mode. */
  dependsOn?: { change: string; state: "confirmed" | "completed" }[];
  consent?: { actor: string; waitingFor: string[] };
  id: string;
  kind: ChangeKind;
  vehicle: string;
  task?: string;
  title: string;
  summary: string;
  reasons: Reason[];
  alternatives: Alternative[];
  /** what happens if the operator rejects it */
  ifRejected: string;
  /** ghost geometry */
  path?: LonLat[];
  at?: LonLat;
  radiusM?: number;
  etaS?: number;
  /** the trajectory this vehicle abandons if approved */
  before?: { path: LonLat[]; label: string };
  /** what it will do, phase by phase */
  timeline?: Phase[];
  /** deadline of the task it serves, seconds from the decision */
  deadlineS?: number;
  /** cost of the chosen option and its parts */
  cost?: number;
  breakdown?: CostPart[];
  /** "Beats ROVER-5 by 9 min: already at the FSP" */
  whyNot?: string;
  /** sim time the operator decided */
  decidedT?: number;
  /** sim time this step's effect was first observed (it then stays achieved) */
  achievedT?: number;
  /** who approved it: the operator, or SHEPHERD under delegated authority */
  decidedBy?: "operator" | "shepherd";
  /** after approval: how it is going */
  progress?: { state: "underway" | "done" | "failed" | "unknown" | "interrupted"; text: string };
  execution?: { state: "approved" | "sent" | "confirmed" | "completed" | "failed" | "unknown" | "interrupted"; updatedT: number; detail?: string };
  verifies?: string[];
  /** a task moving from one vehicle to another */
  handoff?: { from: string; to: string; what: string };
  status: ChangeStatus;
}

/** The same problem told for someone with no military background. */
export interface StoryStep { vehicle: string; text: string; changeId?: string }
export interface Story {
  /** "ROVER-3's battery is failing" */
  headline: string;
  /** one short sentence: what happened */
  what: string;
  /** what SHEPHERD suggests, in order */
  steps: StoryStep[];
  /** what you get if you say yes */
  result: string;
  tone: "ok" | "warn" | "crit";
  /** places to frame when showing it on the map */
  focus: LonLat[];
}

/** One problem in plain language and the steps that solve it. */
export interface Issue {
  id: string;
  kind: "energy" | "comms" | "task" | "recovery";
  /** stable identity of the problem (e.g. "energy:ROVER-3"): the UI only reacts to new keys */
  key: string;
  /** "ROVER-3 can't finish delivering 600 kg of ammo to 2nd Coy." */
  problem: string;
  /** "A battery cell failed: 18% left, it needs 43% to deliver and drive back." */
  cause: string;
  /** "ROVER-3 returns to the FSP. ROVER-6 takes over the ammo, arriving 02:20Z." */
  solution: string;
  /** steps (changes) that implement the solution; empty when nothing is feasible */
  changeIds: string[];
  story?: Story;
  /** why this needs a human decision (empty: routine, nothing is given up) */
  needsYou?: string[];
  /** set when SHEPHERD approved it on its own, at this authority level */
  autoBy?: Authority;
  /** latest sim time to decide before the proposed solution stops working (e.g. the rover can no longer get home) */
  decideBy?: number;
  /** what happens if nobody decides by then, in a few words */
  decideByWhy?: string;
}

/** How the plan was found. */
export interface SearchStats {
  method: string;
  /** Proof scope is this assignment under its stated cost model, not the whole mission. */
  quality?: "feasible" | "best-within-budget" | "proven-optimal";
  firstFeasibleMs?: number;
  searchMs?: number;
  /** decisions the search had to make (deliveries, relays) */
  needs: number;
  /** complete plans scored */
  plansEvaluated: number;
  /** size of the full search space (every combination, including "leave unserved") */
  possiblePlans: number;
  /** search tree nodes visited (after pruning) */
  nodes: number;
  /** total cost of the chosen plan and of a greedy plan, same cost model */
  cost: number;
  greedyCost: number;
  /** ranked outcome of the chosen plan and of the greedy plan: primary deadlines missed, value lost, cost */
  objective?: { deadlinesMissed: number; valueLost: number; cost: number };
  greedyObjective?: { deadlinesMissed: number; valueLost: number; cost: number };
  /** which strategy produced the plan */
  strategy?: "optimal" | "greedy" | "priority-rule";
}

export interface Proposal {
  id: string;
  label: string;
  createdT: number;
  solveMs: number;
  triggers: string[];
  issues: Issue[];
  changes: Change[];
  search: SearchStats;
}

export interface Constraint {
  id: string;
  kind: "avoid-route" | "block-route" | "exclude-vehicle";
  label: string;
  createdT: number;
  path?: LonLat[];
  vehicle?: string;
}

/** How much SHEPHERD may do without asking (delegated authority). */
export type Authority = "ask-all" | "routine" | "auto";

export interface PlanState {
  coordination?: import("./coordination").CoordinationState;
  loanSuggestions?: import("./coordination").LoanSuggestion[];
  /** Retained per-vehicle operator group receipts, separate from proposal decisions. */
  groupOrders?: { confirmed: number; rejected: number };
  /** weather, road conditions and river currents as known to the operator (forecasts and reports) */
  environment?: Environment;
  /** current delegated authority level */
  authority?: Authority;
  tasks: Task[];
  proposals: Proposal[];
  constraints: Constraint[];
  zones: Zone[];
  /** sim seconds of the next scripted event, for the demo "next event" button */
  nextScriptT: number | null;
}

export interface Anomaly {
  id: string;
  vehicle: string;
  kind: "telemetry" | "energy" | "fault";
  text: string;
  severity: "warn" | "crit";
  state: "open" | "acknowledged" | "in-progress" | "resolved";
  openedT: number;
  updatedT: number;
  acknowledgedT?: number;
  resolvedT?: number;
}

export interface MonitorState {
  anomalies: Anomaly[];
  planner: { state: "idle" | "busy" | "error"; detail?: string; lastCompletedAt?: number };
}

export type Severity = "info" | "warn" | "crit";
export interface SimEvent {
  id: number;
  /** sim time, seconds since scenario start */
  t: number;
  vehicle: string;
  severity: Severity;
  code:
    | "battery-low" | "battery-critical" | "failsafe-rtb" | "battery-depleted" | "forced-landing"
    | "link-lost" | "link-restored" | "landed" | "arrived"
    | "battery-fault" | "jamming" | "new-task" | "plan" | "decision" | "delivered" | "task" | "fault" | "weather";
  text: string;
  source?: "telemetry" | "operator" | "assessment" | "simulation";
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
/** Ground truth for the exercise-control (injector) console only: never sent to the operator. */
export interface TruthVehicle {
  id: string;
  pos: LonLat;
  energy: number;
  status: VehicleStatus;
  /** real radio link quality (the operator only sees it while in contact) */
  link: number;
  faults: VehicleState["faults"];
  depleted: boolean;
  destroyed: boolean;
  recoveryAt?: number;
}

/** A scripted inject from the scenario, with whether it has fired. */
export interface ScriptItem { index: number; at: string; t: number; kind: string; label: string; fired: boolean }

export type ServerPayload =
  | { type: "group-result"; result: GroupResult }
  | { type: "truth"; t: number; vehicles: TruthVehicle[]; script: ScriptItem[]; environment?: Environment }
  | {
      type: "init";
      identity?: { mode: "single" | "multi-demo"; principal: string | null };
      scenario: { id: string; name: string; start: string };
      sites: Site[];
      /** planned route per vehicle: [lon, lat, elevation m MSL] */
      routes: Record<string, RoutePath>;
      /** waterway centrelines (rivers) for drawing water */
      waterways: Record<string, LonLat[]>;
      /** recent events, oldest first */
      events: SimEvent[];
      graphics: TacticalGraphics;
      plan: PlanState;
      t?: number;
      speed?: number;
      vehicles?: VehicleState[];
      monitor?: MonitorState;
    }
  | { type: "plan"; plan: PlanState }
  | { type: "tick"; t: number; speed: number; vehicles: VehicleState[] }
  | { type: "events"; events: SimEvent[] }
  | { type: "monitor"; monitor: MonitorState }
  | { type: "error"; message: string }
  | { type: "routes"; routes: Record<string, RoutePath> };

/** Session and monotonic sequence identify coherent server updates across reset/reconnect. */
export type ServerMessage = ServerPayload & { session?: string; seq?: number };

export type ClientMessage =
  | import("./coordination").CoordinationMessage
  | { type: "group-command"; requestId: string; vehicles: string[]; action: "rtb" | "assign"; tasks?: string[] }
  | { type: "acknowledge-anomaly"; id: string }
  | { type: "retry-planner" }
  | { type: "fire-script"; index: number }
  | { type: "set-authority"; level: Authority }
  | { type: "setSpeed"; speed: number }
  /** restart; optionally with another scenario (file name in data/scenarios, e.g. "lt-brigade45-0310-x200") */
  | { type: "reset"; scenario?: string }
  /** jump the simulation forward to sim time t (seconds) */
  | { type: "seek"; t: number }
  | {
      type: "decide";
      proposalId: string;
      changeId: string;
      action: "approve" | "reject";
      /** reject with a reason the planner must respect from now on */
      override?: "avoid-route" | "block-route" | "exclude-vehicle";
      /** approve, but with this alternative vehicle instead ("modify") */
      alternative?: string;
    }
  | { type: "approve-all"; proposalId: string }
  /** approve or reject every step of one issue's solution */
  | { type: "decide-issue"; proposalId: string; issueId: string; action: "approve" | "reject"; override?: "avoid-route" | "block-route" | "exclude-vehicle" }
  | { type: "remove-constraint"; id: string }
  | { type: "inject"; injection: Injection };

export interface GroupResult {
  requestId: string;
  action: "rtb" | "assign";
  /** Confirmed means accepted by the simulator, not observed completion. */
  results: { vehicle: string; task?: string; state: "confirmed" | "rejected"; detail: string }[];
  unassignedTasks: string[];
}
