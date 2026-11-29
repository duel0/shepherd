import { useCallback, useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, LineLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { LonLat, RoutePath, Site, VehicleState } from "@shepherd/shared";
import { history, LAYERS, useStore, type LayerKey } from "./store";
import { iconPx, siteIcon, symbolFontReady, vehicleIcon } from "./symbols";
import { HoverCard } from "./TelemetryPanel";
import { VehicleTwin } from "./twin/Twin";
import { mgrs } from "./format";
import { GroupControls } from "./GroupControls";
import { selectionGesture } from "./selectionGesture";
import type { VehicleMenuContext } from "./vehicleMenu";
import { proposedActionLabel } from "./proposedActionLabel";
import { tacticalLayers } from "./tactical";
import { PathStyleExtension, type PathStyleExtensionProps } from "@deck.gl/extensions";
import type { Change, Constraint, LonLat as LL, Zone } from "@shepherd/shared";

const dashExt = new PathStyleExtension({ dash: true });
const GHOST: Record<Change["kind"], [number, number, number]> = {
  // every proposed action is drawn white: colour on the map is kept for warnings (yellow) and critical (red)
  assign: [235, 243, 247], rtb: [235, 243, 247], recon: [235, 243, 247], relay: [235, 243, 247], recovery: [235, 243, 247], search: [235, 243, 247],
};

/** Cumulative distances along a path (cached per path array). */
const cumCache = new WeakMap<LL[], number[]>();
function cumOf(path: LL[]): number[] {
  let c = cumCache.get(path);
  if (!c) {
    c = [0];
    for (let i = 1; i < path.length; i++) {
      const dx = (path[i][0] - path[i - 1][0]) * Math.cos((path[i][1] * Math.PI) / 180), dy = path[i][1] - path[i - 1][1];
      c.push(c[i - 1] + Math.hypot(dx, dy));
    }
    cumCache.set(path, c);
  }
  return c;
}
/** Point at fraction f (0..1) along a path. */
function along(path: LL[], f: number): LL {
  const cum = cumOf(path), d = f * cum[cum.length - 1];
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const t = (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
}

/**
 * Position updates that jump (a vehicle comes back into radio contact and its last known
 * position is replaced by a fresh fix) glide on screen instead of popping.
 */
const GLIDE_MS = 1200;
const GLIDE_MIN_M = 600; // above normal per-update movement even at 120× speed
const lastFix = new Map<string, LL>();
const glides = new Map<string, { from: LL; t0: number }>();
let glideScenario: unknown = null;
const metres = (a: LL, b: LL) => Math.hypot((a[0] - b[0]) * 111_320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110_540);
function shownPos(id: string, pos: LL, now: number): LL {
  const prev = lastFix.get(id);
  const g = glides.get(id);
  const ease = (f: number) => 1 - (1 - f) ** 3;
  const current = (): LL => {
    if (!g || !prev) return prev ?? pos;
    const f = ease(Math.min(1, (now - g.t0) / GLIDE_MS));
    return [g.from[0] + (prev[0] - g.from[0]) * f, g.from[1] + (prev[1] - g.from[1]) * f];
  };
  if (prev && metres(prev, pos) > GLIDE_MIN_M) glides.set(id, { from: current(), t0: now });
  lastFix.set(id, pos);
  const gg = glides.get(id);
  if (!gg) return pos;
  const f = (now - gg.t0) / GLIDE_MS;
  if (f >= 1) { glides.delete(id); return pos; }
  const e = ease(f);
  return [gg.from[0] + (pos[0] - gg.from[0]) * e, gg.from[1] + (pos[1] - gg.from[1]) * e];
}

type Pending = Change & { createdT: number; step: number };
type Label = { pos: LL; text: string; color: [number, number, number]; prio?: number };

/** Keep the most important labels when they would overlap on screen (hovered > ETAs > the rest). */
function declutter(labels: Label[], project: (p: LL) => [number, number] | null): Label[] {
  const kept: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const out: Label[] = [];
  for (const l of [...labels].sort((a, b) => (b.prio ?? 0) - (a.prio ?? 0))) {
    const p = project(l.pos);
    if (!p) { out.push(l); continue; }
    const w = l.text.length * 6.6 + 12, x0 = p[0] - w / 2, x1 = p[0] + w / 2, y1 = p[1] - 18, y0 = y1 - 17;
    if (kept.some((k) => x0 < k.x1 && x1 > k.x0 && y0 < k.y1 && y1 > k.y0)) continue;
    kept.push({ x0, x1, y0, y1 });
    out.push(l);
  }
  return out;
}

/**
 * Decision layers: jamming zones, operator constraints, and the proposed re-allocation:
 * abandoned trajectories (red, crossed out), new trajectories (animated), step numbers,
 * ETA / handoff labels, and a preview of an alternative vehicle's route on hover.
 */
function planLayers(
  zones: Zone[], constraints: Constraint[], pending: Pending[], hover: string | null,
  vehiclePos: (id: string) => LL | undefined, clock: (t: number) => string,
  alt: { path: LL[]; vehicle: string; eta: string } | null, now: number,
  project: (p: LL) => [number, number] | null,
) {
  const withPath = pending.filter((c) => c.path && c.path.length > 1);
  const relays = pending.filter((c) => c.kind === "relay" && c.at);
  const abandoned = pending.filter((c) => c.before && c.before.path.length > 1);
  const hovered = new Set(hover?.split("|") ?? []);
  const focus = (c: Change) => !hover || hovered.has(c.id);
  const w = (c: Change) => (hovered.has(c.id) ? 5 : 3);
  const a = (c: Change) => (focus(c) ? 235 : 70);
  // Comets running along each new trajectory: direction of travel at a glance.
  const comets: { pos: LL; color: [number, number, number, number]; r: number }[] = [];
  for (const c of withPath) {
    const len = cumOf(c.path!).at(-1)!;
    const n = Math.max(2, Math.min(7, Math.round(len / 0.04)));
    const phase = (now / 4000) % 1;
    for (let k = 0; k < n; k++) {
      const f = (phase + k / n) % 1;
      comets.push({ pos: along(c.path!, f), color: [...GHOST[c.kind], focus(c) ? 255 : 80], r: hovered.has(c.id) ? 5 : 3.5 });
    }
  }
  const labels: Label[] = [];
  for (const c of withPath) {
    if (c.kind === "recon") continue;
    const eta = c.etaS !== undefined ? clock(c.createdT + c.etaS) : "";
    const lateBy = c.deadlineS !== undefined && c.etaS !== undefined ? c.etaS - c.deadlineS : undefined;
    const tail = lateBy === undefined ? "" : lateBy > 0 ? ` · ${Math.round(lateBy / 60)} MIN LATE` : ` · ${Math.round(-lateBy / 60)} MIN EARLY`;
    if (c.kind !== "relay") labels.push({ pos: c.path!.at(-1)!, text: proposedActionLabel(c, eta, tail), color: [235, 243, 247], prio: (hovered.has(c.id) ? 10 : 0) + (c.kind === "assign" ? 4 : 3) });
  }
  for (const c of relays) labels.push({ pos: c.at!, text: proposedActionLabel(c, c.etaS !== undefined ? clock(c.createdT + c.etaS) : ""), color: [235, 243, 247], prio: (hovered.has(c.id) ? 10 : 0) + 3 });
  for (const c of abandoned) labels.push({ pos: along(c.before!.path, 0.5), text: `IF APPROVED · ${c.vehicle} LEAVES ${c.before!.label.replace("→ ", "TO ").replace("FSP", "BASE").toUpperCase()}`, color: [235, 243, 247], prio: (hovered.has(c.id) ? 10 : 0) + 1 });
  for (const c of pending) if (c.handoff) {
    const p = vehiclePos(c.handoff.from);
    if (p) labels.push({ pos: p, text: `IF APPROVED · ${c.handoff.what.toUpperCase()} GOES TO ${c.handoff.to}`, color: [235, 243, 247], prio: (hovered.has(c.id) ? 10 : 0) + 2 });
  }
  const steps = pending.map((c) => ({ c, pos: vehiclePos(c.vehicle) })).filter((x) => x.pos) as { c: Pending; pos: LL }[];
  const mono = { fontFamily: "IBM Plex Mono, monospace", characterSet: "auto" as const };
  return [
    new ScatterplotLayer<Zone>({
      id: "jam-zones", data: zones.filter((z) => z.active), getPosition: (z) => z.center, getRadius: (z) => z.radiusM,
      stroked: true, filled: true, getFillColor: [193, 45, 48, 38], getLineColor: [255, 90, 90, 200], lineWidthUnits: "pixels", getLineWidth: 2,
    }),
    new TextLayer<Zone>({
      id: "jam-labels", data: zones.filter((z) => z.active), getPosition: (z) => z.center, getText: () => "EW · GNSS/RF JAMMING",
      getSize: 11, getColor: [255, 140, 140, 255], ...mono, fontWeight: 700,
      background: true, getBackgroundColor: [40, 8, 10, 220], backgroundPadding: [5, 2],
    }),
    new PathLayer<Constraint, PathStyleExtensionProps<Constraint>>({
      id: "constraints", data: constraints.filter((c) => c.path), getPath: (c) => c.path!, getColor: [240, 157, 36, 220],
      getWidth: 5, widthUnits: "pixels", getDashArray: [3, 2], extensions: [dashExt],
    }),
    new TextLayer<Constraint>({
      id: "constraint-labels", data: constraints.filter((c) => c.path), getPosition: (c) => c.path![Math.floor(c.path!.length * 0.6)],
      getText: () => "AVOID · UNDER OBSERVATION", getSize: 10, getColor: [240, 157, 36, 255], ...mono, fontWeight: 700,
      background: true, getBackgroundColor: [13, 18, 21, 230], backgroundPadding: [4, 2],
    }),
    // What gets abandoned: the old trajectory, red and dotted.
    new PathLayer<Pending, PathStyleExtensionProps<Pending>>({
      id: "abandoned", data: abandoned, getPath: (c) => c.before!.path, getColor: (c) => [255, 100, 100, focus(c) ? 170 : 50],
      getWidth: 3, widthUnits: "pixels", getDashArray: [1.5, 2.5], extensions: [dashExt], capRounded: true,
      updateTriggers: { getColor: hover },
    }),
    // Alternative vehicle previewed from the comparison chart.
    new PathLayer<{ path: LL[] }, PathStyleExtensionProps<{ path: LL[] }>>({
      id: "alt-preview", data: alt ? [alt] : [], getPath: (d) => d.path, getColor: [200, 210, 215, 210],
      getWidth: 3, widthUnits: "pixels", getDashArray: [4, 3], extensions: [dashExt],
    }),
    // New trajectories: soft glow + solid line + running comets.
    new PathLayer<Pending>({
      id: "ghost-glow", data: withPath, getPath: (c) => c.path!, getColor: (c) => [...GHOST[c.kind], focus(c) ? 45 : 12],
      getWidth: (c) => w(c) + 8, widthUnits: "pixels", capRounded: true, jointRounded: true,
      updateTriggers: { getWidth: hover, getColor: hover },
    }),
    new PathLayer<Pending>({
      id: "ghost-routes", data: withPath, getPath: (c) => c.path!, getColor: (c) => [...GHOST[c.kind], a(c)],
      getWidth: w, widthUnits: "pixels", capRounded: true, jointRounded: true,
      updateTriggers: { getWidth: hover, getColor: hover },
    }),
    new ScatterplotLayer<(typeof comets)[number]>({
      id: "ghost-comets", data: comets, getPosition: (d) => d.pos, getRadius: (d) => d.r, radiusUnits: "pixels",
      getFillColor: (d) => d.color, stroked: true, getLineColor: [13, 18, 21, 255], lineWidthUnits: "pixels", getLineWidth: 1,
    }),
    new LineLayer<Pending>({
      id: "ghost-relay-legs", data: relays.filter((c) => vehiclePos(c.vehicle)), getSourcePosition: (c) => vehiclePos(c.vehicle)!, getTargetPosition: (c) => c.at!,
      getColor: (c) => [...GHOST.relay, a(c)], getWidth: w, widthUnits: "pixels", updateTriggers: { getWidth: hover, getColor: hover },
    }),
    new ScatterplotLayer<Pending>({
      id: "ghost-relays", data: relays, getPosition: (c) => c.at!, getRadius: (c) => (c.radiusM ?? 500) * (1 + 0.25 * Math.sin(now / 300)),
      stroked: true, filled: true, getFillColor: [...GHOST.relay, 30], getLineColor: (c) => [...GHOST.relay, a(c)], lineWidthUnits: "pixels", getLineWidth: w,
      updateTriggers: { getLineWidth: hover, getLineColor: hover },
    }),
    // Step numbers on the vehicles involved.
    new TextLayer<{ c: Pending; pos: LL }>({
      id: "step-numbers", data: steps, getPosition: (d) => d.pos, getText: (d) => String(d.c.step), getSize: 11,
      getColor: [13, 18, 21, 255], ...mono, fontWeight: 700, getPixelOffset: [17, -17],
      background: true, getBackgroundColor: (d) => [...GHOST[d.c.kind], focus(d.c) ? 255 : 90], backgroundPadding: [4, 1],
      getBorderColor: [13, 18, 21, 255], getBorderWidth: 1, updateTriggers: { getBackgroundColor: hover },
    }),
    new TextLayer<Label>({
      id: "plan-labels", data: declutter([...labels, ...(alt ? [{ pos: alt.path.at(-1)!, text: `IF ${alt.vehicle}: ARRIVES ${alt.eta}`, color: [200, 210, 215] as [number, number, number], prio: 20 }] : [])], project),
      getPosition: (d) => d.pos, getText: (d) => d.text, getColor: (d) => [...d.color, 255], getSize: 10.5, ...mono, fontWeight: 700,
      getPixelOffset: [0, -20], background: true, getBackgroundColor: [13, 18, 21, 225], backgroundPadding: [5, 2],
      getTextAnchor: "middle", getAlignmentBaseline: "bottom",
    }),
  ];
}
import { localHms, simDate, zuluHm } from "./time";

import { BASEMAP_STYLE, DEM_SOURCE, EXAGGERATION } from "./tiles";

const STYLE = BASEMAP_STYLE;
type RGB = [number, number, number];
type P3 = [number, number, number];
const NEUTRAL: RGB = [174, 184, 189];
const WHITE: RGB = [235, 243, 247];
const OK: RGB = [174, 184, 189]; // neutral: colour only for warning / critical
const WARN: RGB = [240, 157, 36];
const CRIT: RGB = [193, 45, 48];
const INFO: RGB = [50, 132, 208];
const linkColor = (q: number): RGB => (q < 0.2 ? CRIT : q < 0.4 ? WARN : OK);
const TRAIL = 40; // samples ≈ 20 s of wall time

function LayerMenu() {
  const [open, setOpen] = useState(false);
  const layers = useStore((s) => s.layers);
  const toggle = useStore((s) => s.toggleLayer);
  const on = Object.values(layers).filter(Boolean).length;
  return (
    <div className="layer-menu">
      <button className={`hud-btn layers-btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)} title="Map layers">
        ☰ LAYERS <span className="muted">{on}</span>
      </button>
      {open && (
        <div className="layer-list">
          {(Object.keys(LAYERS) as LayerKey[]).map((k) => (
            <label key={k}>
              <input type="checkbox" checked={layers[k]} onChange={() => toggle(k)} />
              <span>{LAYERS[k]}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [cursor, setCursor] = useState<LonLat | null>(null);
  const [zoom, setZoom] = useState(9.7);
  const [context, setContext] = useState<VehicleMenuContext | null>(null);
  const closeContext = useCallback(() => setContext(null), []);
  const projectVehicle = useCallback((id: string) => {
    const vehicle = useStore.getState().vehicles.find((v) => v.id === id), m = map.current, container = el.current;
    if (!vehicle || !m || !container) return null;
    const point = m.project(shownPos(id, vehicle.pos, performance.now()));
    return { x: point.x, y: point.y, width: container.clientWidth, height: container.clientHeight };
  }, []);
  const [box, setBox] = useState<{ x: number; y: number; endX: number; endY: number } | null>(null);
  const boxStart = useRef<{ x: number; y: number; additive: boolean } | null>(null);
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const start = boxStart.current, rect = el.current?.getBoundingClientRect();
      if (start && rect) setBox({ ...start, endX: e.clientX - rect.left, endY: e.clientY - rect.top });
    };
    const end = (e: MouseEvent) => {
      const start = boxStart.current, rect = el.current?.getBoundingClientRect(), m = map.current;
      if (!start || !rect || !m) return;
      const endX = e.clientX - rect.left, endY = e.clientY - rect.top;
      const picked = useStore.getState().vehicles.filter((v) => {
        const p = m.project(v.pos);
        return p.x >= Math.min(start.x, endX) && p.x <= Math.max(start.x, endX) && p.y >= Math.min(start.y, endY) && p.y <= Math.max(start.y, endY);
      }).map((v) => v.id);
      useStore.getState().selectMany(start.additive ? [...useStore.getState().selectedIds, ...picked] : picked);
      boxStart.current = null; setBox(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      boxStart.current = null; setBox(null); setContext(null); useStore.getState().select(null);
    };
    window.addEventListener("mousemove", move); window.addEventListener("mouseup", end); window.addEventListener("keydown", escape);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", end); window.removeEventListener("keydown", escape); };
  }, []);
  const terrain3d = useStore((s) => s.terrain3d);
  const setTerrain3d = useStore((s) => s.setTerrain3d);

  useEffect(() => {
    const m = new maplibregl.Map({
      container: el.current!,
      style: STYLE,
      center: [25.22, 54.31],
      zoom: 9.7,
      maxPitch: 75,
      attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    m.boxZoom.disable();
    m.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    m.on("style.load", () => {
      // Quieter basemap labels so callsigns and symbols stand out.
      for (const layer of m.getStyle().layers ?? []) {
        if (layer.type === "symbol") m.setPaintProperty(layer.id, "text-opacity", 0.45);
      }
      m.addSource("dem", DEM_SOURCE);
      m.addSource("dem-shade", DEM_SOURCE);
      const firstSymbol = m.getStyle().layers?.find((l) => l.type === "symbol")?.id;
      m.addLayer(
        {
          id: "hillshade", type: "hillshade", source: "dem-shade",
          layout: { visibility: "none" },
          paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#5a646a", "hillshade-exaggeration": 0.6 },
        },
        firstSymbol,
      );
    });
    m.on("mousemove", (e) => setCursor([e.lngLat.lng, e.lngLat.lat]));
    m.on("mouseout", () => setCursor(null));
    m.on("zoom", () => setZoom(m.getZoom()));
    m.on("zoomend", () => useStore.setState({ zoom: m.getZoom() }));
    const o = new MapboxOverlay({ interleaved: false, layers: [] });
    m.addControl(o);
    map.current = m;
    overlay.current = o;
    if (import.meta.env.DEV) Object.assign(window, { __overlay: o, __map: m });
    // Redraw when the map area changes size (panel drag, banner, window), not only on window resize.
    let frame = 0;
    const ro = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => m.resize()); });
    ro.observe(el.current!);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); m.remove(); };
  }, []);

  // 2D ↔ 3D: terrain, hillshade and a pitched camera.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    // isStyleLoaded() is false while any tile is still loading (always, in 3D, while terrain
    // streams in), so it must not gate the toggle: wait only until the layers exist.
    const apply = () => {
      if (!m.getLayer("hillshade") || !m.getSource("dem")) return false;
      if (terrain3d) {
        m.setTerrain({ source: "dem", exaggeration: EXAGGERATION });
        m.setLayoutProperty("hillshade", "visibility", "visible");
        m.easeTo({ pitch: 62, bearing: -25, duration: 1400 });
      } else {
        m.setTerrain(null);
        m.setLayoutProperty("hillshade", "visibility", "none");
        m.easeTo({ pitch: 0, bearing: 0, duration: 1000 });
      }
      useStore.setState({}); // re-render layers with/without elevation
      return true;
    };
    if (apply()) return;
    const retry = () => { if (apply()) m.off("styledata", retry); };
    m.on("styledata", retry);
    return () => { m.off("styledata", retry); };
  }, [terrain3d]);

  // Rebuild deck layers on every store change (10 Hz ticks).
  useEffect(() => {
    const render = () => {
      const { vehicles: raw, sites, routes, selectedId, selectedIds, select, setHover, t, terrain3d, scenario, graphics, zoom, layers, plan, hoverChange, hoverAlt } = useStore.getState();
      // A reset or a jump in time (new scenario object) is not a glide.
      if (scenario !== glideScenario) { glideScenario = scenario; lastFix.clear(); glides.clear(); }
      const nowMs = performance.now();
      const vehicles = raw.map((v) => { const p = shownPos(v.id, v.pos, nowMs); return p === v.pos ? v : { ...v, pos: p }; });
      const pendingChanges: Pending[] = [];
      for (const p of plan?.proposals ?? []) for (const c of p.changes) if (c.status === "pending") pendingChanges.push({ ...c, createdT: p.createdT, step: pendingChanges.length + 1 });
      // Local time, like the big clock and the plain-language cards.
      const clock = (st: number) => (scenario ? localHms(simDate(scenario.start, st)).slice(0, 5) : "");
      const altC = hoverAlt ? pendingChanges.find((c) => c.id === hoverAlt.changeId) : undefined;
      const altA = altC?.alternatives.find((x) => x.vehicle === hoverAlt?.vehicle);
      const altPreview = altC && altA?.path && altA.path.length > 1
        ? { path: altA.path, vehicle: altA.vehicle, eta: altA.etaS !== undefined ? clock(altC.createdT + altA.etaS) : "" } : null;
      const lkp = (v: VehicleState) => (scenario ? `LKP ${zuluHm(simDate(scenario.start, v.lastContact))}` : "LKP");
      const offline = vehicles.filter((v) => !v.contact);
      const z = (m: number) => (terrain3d ? m * EXAGGERATION : 0);
      const pos = (v: VehicleState): P3 => [v.pos[0], v.pos[1], z(v.altMsl)];
      const byId = new Map(vehicles.map((v) => [v.id, v]));
      const selected = selectedId ? byId.get(selectedId) : undefined;
      const trails = vehicles.map((v) => ({
        id: v.id,
        path: (history.get(v.id) ?? []).slice(-TRAIL).map((s): P3 => [s.pos[0], s.pos[1], z(s.altMsl)]).concat([pos(v)]),
      }));
      // Comms links: only the selected vehicle's, unless the "all links" layer is on.
      const links = vehicles.filter((v) => v.type === "ugv.tracked" && v.linkTo && v.contact && (layers.links || v.id === selectedId));
      const linkTarget = (v: VehicleState): P3 => {
        const relay = v.linkVia ? byId.get(v.linkVia) : undefined;
        return relay ? pos(relay) : [v.linkTo![0], v.linkTo![1], z(sites.find((s) => s.kind === "forward_support_point") ? v.altMsl : 0)];
      };
      const pulse = (performance.now() / 1200) % 1;
      const routeData = Object.entries(routes).map(([id, path]) => ({ id, path, boat: byId.get(id)?.type === "usv.surface" }));
      const planAll = planLayers(plan?.zones ?? [], plan?.constraints ?? [], pendingChanges, hoverChange, (id) => vehicles.find((v) => v.id === id)?.pos, clock, altPreview, performance.now(), (p) => { const m = map.current; if (!m) return null; const q = m.project(p as [number, number]); return [q.x, q.y]; });
      const planBelow = planAll.slice(0, -2), planAbove = planAll.slice(-2); // step numbers + labels over the symbols
      overlay.current?.setProps({
        layers: [
          // Tactical graphics sit under everything (2D only: they are not draped on terrain).
          ...tacticalLayers(graphics, sites.find((s) => s.kind === "forward_support_point")?.pos, zoom, !terrain3d, layers),
          ...planBelow,
          new PathLayer<{ id: string; path: RoutePath; boat: boolean }>({
            id: "routes",
            data: routeData,
            getPath: (d) => d.path.map(([x, y, e]): P3 => [x, y, z(e) + (terrain3d ? 3 : 0)]),
            getColor: (d) => [...(d.boat ? INFO : NEUTRAL), d.id === selectedId ? 230 : d.boat ? 140 : 70],
            getWidth: (d) => (d.id === selectedId ? 3.5 : d.boat ? 2.5 : 1.8),
            widthUnits: "pixels",
            updateTriggers: { getColor: selectedId, getWidth: selectedId, getPath: terrain3d },
          }),
          new LineLayer<VehicleState>({
            id: "links",
            data: links,
            getSourcePosition: pos,
            getTargetPosition: linkTarget,
            getColor: (v) => [...linkColor(v.link), v.id === selectedId ? 200 : 60],
            getWidth: (v) => (v.id === selectedId ? 2 : 1),
            widthUnits: "pixels",
            updateTriggers: { getColor: [selectedId, t], getWidth: selectedId },
          }),
          new ScatterplotLayer<VehicleState>({
            id: "relay-orbits",
            data: vehicles.filter((v) => v.status === "orbiting"),
            getPosition: pos,
            getRadius: 600,
            stroked: true,
            filled: false,
            getLineColor: [...INFO, 120],
            lineWidthUnits: "pixels",
            getLineWidth: 1,
          }),
          new PathLayer<{ id: string; path: P3[] }>({
            id: "trails",
            visible: layers.trails,
            data: trails,
            getPath: (d) => d.path,
            getColor: [235, 243, 247, 70],
            getWidth: 2,
            widthUnits: "pixels",
            capRounded: true,
            jointRounded: true,
          }),
          // Altitude drop lines for aircraft in 3D.
          new LineLayer<VehicleState>({
            id: "drop-lines",
            data: terrain3d ? vehicles.filter((v) => v.type.startsWith("uav")) : [],
            getSourcePosition: pos,
            getTargetPosition: (v) => [v.pos[0], v.pos[1], z(v.ground)],
            getColor: [235, 243, 247, 90],
            getWidth: 1,
            widthUnits: "pixels",
          }),
          new IconLayer<Site>({
            id: "sites",
            data: sites,
            getPosition: (s) => [s.pos[0], s.pos[1], 0],
            getIcon: (s) => siteIcon(s),
            getSize: (s) => iconPx(siteIcon(s)),
            sizeUnits: "pixels",
            visible: !terrain3d, // site elevations are not sent yet; avoid floating symbols in 3D
          }),
          new ScatterplotLayer<VehicleState>({
            id: "select-pulse",
            data: vehicles.filter((v) => selectedIds.includes(v.id)),
            getPosition: pos,
            getRadius: (_, { index }) => 14 + ((pulse + index * 0.5) % 1) * 26,
            radiusUnits: "pixels",
            stroked: true,
            filled: false,
            billboard: true,
            getLineColor: (_, { index }) => [...WHITE, Math.round(255 * (1 - ((pulse + index * 0.5) % 1)))],
            lineWidthUnits: "pixels",
            getLineWidth: 2,
            updateTriggers: { getRadius: t, getLineColor: t },
          }),
          // Last known position: grey ring around vehicles out of contact.
          new ScatterplotLayer<VehicleState>({
            id: "lkp-rings",
            data: offline,
            getPosition: pos,
            getRadius: 20,
            radiusUnits: "pixels",
            stroked: true,
            filled: true,
            getFillColor: [146, 154, 157, 25],
            getLineColor: [146, 154, 157, 160],
            lineWidthUnits: "pixels",
            getLineWidth: 1.5,
          }),
          new TextLayer<VehicleState>({
            id: "lkp-labels",
            data: offline,
            getPosition: pos,
            getText: lkp,
            getSize: 10,
            getColor: [201, 210, 214, 230],
            getPixelOffset: [0, 26],
            fontFamily: "IBM Plex Mono, monospace",
            fontWeight: 600,
            background: true,
            getBackgroundColor: [13, 18, 21, 220],
            backgroundPadding: [4, 1],
          }),
          new IconLayer<VehicleState>({
            id: "vehicles",
            data: vehicles,
            pickable: true,
            getPosition: pos,
            getIcon: (v) => vehicleIcon(v, selectedIds.includes(v.id), lkp(v)),
            getSize: (v) => iconPx(vehicleIcon(v, selectedIds.includes(v.id), lkp(v))),
            sizeUnits: "pixels",
            onClick: (info, event) => {
              const gesture = selectionGesture(event);
              if (gesture.secondary) return true;
              select(info.object ? info.object.id : null, gesture.additive);
              return true;
            },
            onHover: (info) => setHover(info.object ? { id: info.object.id, x: info.x, y: info.y } : null),
            updateTriggers: { getIcon: [selectedIds, t], getSize: [selectedIds, t] },
          }),
          ...planAbove,
        ],
        getCursor: ({ isHovering }) => (isHovering ? "pointer" : "crosshair"),
      });
    };
    render();
    symbolFontReady.then(render); // re-render once the monospace font is available
    // Animate proposed trajectories (~30 fps) while something awaits a decision.
    let raf = 0, last = 0;
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (ts - last < 33) return;
      last = ts;
      if (glides.size || useStore.getState().plan?.proposals.some((p) => p.changes.some((c) => c.status === "pending"))) render();
    };
    raf = requestAnimationFrame(loop);
    const unsub = useStore.subscribe(render);
    return () => { cancelAnimationFrame(raf); unsub(); };
  }, []);

  // "Show me on the map": frame the places a problem involves.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const f = s.focusMap;
        if (!f || f === prev.focusMap || !map.current || !f.pts.length) return;
        const xs = f.pts.map((p) => p[0]), ys = f.pts.map((p) => p[1]);
        const pad = 0.02;
        map.current.fitBounds([[Math.min(...xs) - pad, Math.min(...ys) - pad], [Math.max(...xs) + pad, Math.max(...ys) + pad]], { padding: 80, duration: 1200, maxZoom: 12.5 });
      }),
    [],
  );

  // Fly to a vehicle when it is selected.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.selectedIds.length <= 1 && s.selectedId && s.selectedId !== prev.selectedId) {
          const v = s.vehicles.find((x) => x.id === s.selectedId);
          if (v) map.current?.easeTo({ center: v.pos, zoom: Math.max(map.current.getZoom(), 11), duration: 800 });
        }
      }),
    [],
  );

  return (
    <div className="map-wrap" onContextMenu={(e) => {
      if ((e.target as HTMLElement).closest("button, input, .group-controls")) return;
      const r = e.currentTarget.getBoundingClientRect();
      const picked = overlay.current?.pickObject({ x: e.clientX - r.left, y: e.clientY - r.top, layerIds: ["vehicles"], radius: 6 });
      const state = useStore.getState();
      const target = (picked?.object as VehicleState | undefined)?.id ?? state.selectedId ?? state.selectedIds[0];
      if (!target) return;
      e.preventDefault();
      if (!state.selectedIds.includes(target)) state.select(target);
      const selection = useStore.getState();
      setContext({ vehicle: target, selectedIds: [...selection.selectedIds], session: selection.session });
    }} onMouseDownCapture={(e) => {
      if (e.button !== 0 || !e.shiftKey || (e.target as HTMLElement).closest("button, input, .group-controls")) return;
      e.preventDefault(); e.stopPropagation();
      const r = el.current!.getBoundingClientRect();
      boxStart.current = { x: e.clientX - r.left, y: e.clientY - r.top, additive: e.ctrlKey || e.metaKey };
      setBox({ ...boxStart.current, endX: e.clientX - r.left, endY: e.clientY - r.top }); setContext(null);
    }}>
      <div ref={el} className="map" />
      {box && <div className="selection-box" style={{ left: Math.min(box.x, box.endX), top: Math.min(box.y, box.endY), width: Math.abs(box.endX - box.x), height: Math.abs(box.endY - box.y) }} />}
      <GroupControls context={context} close={closeContext} projectVehicle={projectVehicle} />
      <div className="map-selection-help">Select multiple: Ctrl+click · Shift+drag an area · Right-click for orders</div>
      <div className="hud">
        <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
        <div className="hud-readout mono">
          <span className="muted">CURSOR</span> {cursor ? mgrs(cursor) : "—"}
          <span className="muted"> · Z</span> {zoom.toFixed(1)}
        </div>
        <LayerMenu />
        <button className={`hud-btn ${terrain3d ? "on" : ""}`} onClick={() => setTerrain3d(!terrain3d)} title="Toggle 3D terrain (T)">
          {terrain3d ? "3D" : "2D"}
        </button>
      </div>
      <TwinFloat />

      <HoverCard />
    </div>
  );
}

/** The 3D model of the selected vehicle, floating over the map (opened from the camera's 3D button). */
function TwinFloat() {
  const v = useStore((s) => s.vehicles.find((x) => x.id === s.selectedId));
  const on = useStore((s) => s.twinOn);
  const setOn = useStore((s) => s.setTwinOn);
  if (!v || !on) return null;
  return <div className="twin-float"><VehicleTwin v={v} onClose={() => setOn(false)} /></div>;
}
