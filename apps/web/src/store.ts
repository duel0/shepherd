import { create } from "zustand";
import type { Environment, GroupResult, LonLat, MonitorState, PlanState, RoutePath, ServerMessage, SimEvent, Site, TacticalGraphics, VehicleState, ScriptItem, TruthVehicle } from "@shepherd/shared";

export interface Sample { t: number; energy: number; spd: number; link: number; alt: number; altMsl: number; ground: number; pos: LonLat }

const HISTORY = 240; // samples kept per vehicle
const SAMPLE_EVERY = 5; // ticks (10 Hz → 2 samples per second)

/** Telemetry history lives outside React state: it changes every tick and is read on render. */
export const history = new Map<string, Sample[]>();
let tickCount = 0;

interface Hover { id: string; x: number; y: number }

export const LAYERS = {
  frontier: "Border · FLOT",
  routes: "Supply routes",
  control: "Phase lines · CPs",
  grid: "MGRS grid",
  rings: "Range rings",
  trails: "Trails",
  links: "All comms links",
} as const;
export type LayerKey = keyof typeof LAYERS;

interface State {
  identity: { mode: "single" | "multi-demo"; principal: string | null };
  onlyMine: boolean;
  /** exercise control only: ground truth and the scenario's scripted injects */
  truth: TruthVehicle[];
  script: ScriptItem[];
  /** exercise control only: the TRUE weather, road conditions and river currents (the operator sees forecasts/reports) */
  truthEnv: Environment | null;
  connected: boolean;
  lastTickAt: number | null;
  session: string | null;
  sequence: number;
  monitor: MonitorState | null;
  serverError: string | null;
  scenario: { id: string; name: string; start: string } | null;
  sites: Site[];
  routes: Record<string, RoutePath>;
  waterways: Record<string, LonLat[]>;
  /** event log, oldest first */
  events: SimEvent[];
  graphics: TacticalGraphics | null;
  plan: PlanState | null;
  /** right panel tab */
  tab: "plan" | "vehicle" | "monitor" | "missions";
  setTab: (t: State["tab"]) => void;
  /** a jamming zone waiting for a map click to be placed */
  /** change hovered in the plan panel (highlighted on the map) */
  hoverChange: string | null;
  setHoverChange: (id: string | null) => void;
  /** an alternative vehicle hovered in a comparison: previewed on the map */
  hoverAlt: { changeId: string; vehicle: string } | null;
  /** ask the map to frame these points ("show me on the map") */
  focusMap: { pts: [number, number][]; n: number } | null;
  showOnMap: (pts: [number, number][]) => void;
  setHoverAlt: (h: { changeId: string; vehicle: string } | null) => void;
  /** map zoom, for zoom-dependent layers */
  zoom: number;
  /** 3D terrain view on the main map */
  terrain3d: boolean;
  /** map layer visibility */
  layers: Record<LayerKey, boolean>;
  toggleLayer: (k: LayerKey) => void;
  /** sensor feed (camera) window */
  twinOn: boolean;
  setTwinOn: (on: boolean) => void;
  setTerrain3d: (on: boolean) => void;
  vehicles: VehicleState[];
  t: number;
  speed: number;
  selectedId: string | null;
  selectedIds: string[];
  groupRequestId: string | null;
  groupResult: GroupResult | null;
  hover: Hover | null;
  setConnected: (c: boolean) => void;
  apply: (m: ServerMessage) => void;
  select: (id: string | null, additive?: boolean) => void;
  selectMany: (ids: string[]) => void;
  setHover: (h: Hover | null) => void;
}

export const useStore = create<State>((set, get) => ({
  identity: { mode: "single", principal: null }, onlyMine: false,
  connected: false,
  lastTickAt: null,
  session: null,
  sequence: -1,
  monitor: null,
  serverError: null,
  truth: [],
  truthEnv: null,
  script: [],
  scenario: null,
  sites: [],
  routes: {},
  waterways: {},
  events: [],
  graphics: null,
  plan: null,
  tab: "monitor",
  setTab: (tab) => set({ tab }),
  hoverChange: null,
  hoverAlt: null,
  focusMap: null,
  setHoverChange: (hoverChange) => set({ hoverChange }),
  setHoverAlt: (hoverAlt) => set({ hoverAlt }),
  showOnMap: (pts) => set((s) => ({ focusMap: { pts, n: (s.focusMap?.n ?? 0) + 1 } })),
  zoom: 9.7,
  vehicles: [],
  t: 0,
  speed: 1,
  selectedId: null,
  selectedIds: [],
  groupRequestId: null,
  groupResult: null,
  hover: null,
  terrain3d: false,
  twinOn: false,
  layers: { frontier: true, routes: true, control: false, grid: false, rings: false, trails: true, links: false },
  toggleLayer: (k) => set((s) => ({ layers: { ...s.layers, [k]: !s.layers[k] } })),
  setTwinOn: (twinOn) => set({ twinOn }),
  setTerrain3d: (terrain3d) => set({ terrain3d }),
  setConnected: (connected) => set({ connected }),
  select: (id, additive = false) => set((s) => {
    const selectedIds = id ? additive ? s.selectedIds.includes(id) ? s.selectedIds.filter((v) => v !== id) : [...s.selectedIds, id].slice(0, 200) : [id] : [];
    return { selectedIds, selectedId: selectedIds.includes(id ?? "") ? id : selectedIds[0] ?? null,
      ...(selectedIds.length === 1 ? { tab: "vehicle" as const } : {}) };
  }),
  selectMany: (ids) => set({ selectedIds: [...new Set(ids)].slice(0, 200), selectedId: ids[0] ?? null }),
  setHover: (hover) => set({ hover }),
  apply: (m) => {
    const sSessionBeforeInit = get().session;
    if (m.session !== undefined && m.seq !== undefined) {
      const s = get();
      if (m.type !== "init" && s.session !== m.session) return;
      if (s.session === m.session && m.seq <= s.sequence) return;
      // Init must publish the new session and its data together: subscribers must
      // never see a new session ID paired with the previous session's event IDs.
      if (m.type !== "init") set({ session: m.session, sequence: m.seq });
    }
    if (m.type === "init") {
      history.clear();
      tickCount = 0;
      set({ identity: m.identity ?? { mode: "single", principal: null }, scenario: m.scenario, sites: m.sites, routes: m.routes, waterways: m.waterways, events: m.events, graphics: m.graphics, plan: m.plan,
        ...(m.session !== undefined && m.seq !== undefined ? { session: m.session, sequence: m.seq } : {}),
        vehicles: m.vehicles ?? [], t: m.t ?? 0, speed: m.speed ?? 1, lastTickAt: null,
        monitor: m.monitor ?? null, serverError: null, hover: null, hoverChange: null, hoverAlt: null, focusMap: null,
        ...(m.session !== undefined && m.session !== sSessionBeforeInit ? { selectedId: null, selectedIds: [], groupRequestId: null, groupResult: null } : {}) });
    } else if (m.type === "routes") set({ routes: m.routes });
    else if (m.type === "monitor") set({ monitor: m.monitor });
    else if (m.type === "truth") set({ truth: m.vehicles, script: m.script, truthEnv: m.environment ?? null });
    else if (m.type === "error") set({ serverError: m.message });
    else if (m.type === "group-result" && m.result.requestId === get().groupRequestId) set({ groupResult: m.result });
    else if (m.type === "plan") {
      // The existing PLAN badge announces updates without replacing the current view.
      set({ plan: m.plan });
    }
    else if (m.type === "events") set((s) => ({ events: [...s.events, ...m.events].slice(-200) }));
    else if (m.type === "tick") {
      if (tickCount++ % SAMPLE_EVERY === 0) {
        for (const v of m.vehicles) {
          const h = history.get(v.id) ?? [];
          h.push({ t: m.t, energy: v.energy, spd: v.spd, link: v.link, alt: v.alt, altMsl: v.altMsl, ground: v.ground, pos: v.pos });
          if (h.length > HISTORY) h.shift();
          history.set(v.id, h);
        }
      }
      set({ t: m.t, speed: m.speed, vehicles: m.vehicles, lastTickAt: performance.now() });
    }
  },
}));
