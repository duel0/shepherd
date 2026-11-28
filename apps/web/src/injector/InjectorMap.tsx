// Exercise-control map: ground truth (where the robots really are) over the operator's picture
// (last known positions of robots the operator has lost), plus the TRUE weather, river and road conditions.
// Click to place jamming, a weather area or road damage, or to pick a destination.
import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, LineLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { LonLat, RoadCondition, RoutePath, Site, VehicleState, WeatherCell, Zone } from "@shepherd/shared";
import { haversineM, weatherAt } from "@shepherd/shared";
import { useStore } from "../store";
import { iconPx, siteIcon, symbolFontReady, vehicleIcon } from "../symbols";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const RED: [number, number, number] = [255, 77, 61];

export type Tool = "select" | "jam" | "request" | "weather" | "road";

/** The operator's report merged with ground truth: what the robot is really doing. */
export function trueState(v: VehicleState, truth: ReturnType<typeof useStore.getState>["truth"]): VehicleState {
  const t = truth.find((x) => x.id === v.id);
  if (!t) return v;
  return { ...v, pos: t.pos, energy: t.energy, status: t.status, faults: t.faults, link: t.link, contact: t.link >= 0.05 && !t.depleted };
}

const WIND_GRID = { lon: [24.95, 25.56, 0.05], lat: [54.12, 54.48, 0.035] } as const;
const PLACES: Tool[] = ["jam", "weather", "road"];
const PREVIEW: Record<string, [number, number, number]> = { jam: RED, weather: [57, 135, 229], road: [255, 140, 40] };
/** fill colour of a weather cell: rain blue, fog grey, wind only faint */
const wxFill = (c: WeatherCell): [number, number, number, number] =>
  c.rain ? [57, 135, 229, 26 + 22 * c.rain] : c.fog ? [170, 180, 190, 55] : [200, 210, 220, 14];

/** Route stretches inside a road condition's circle: drawn red (blocked) or orange (damaged) on the map. */
function damagedStretches(conds: RoadCondition[], routes: Record<string, RoutePath>) {
  const out: { path: LonLat[]; blocked: boolean }[] = [];
  for (const c of conds) for (const path of Object.values(routes)) {
    let run: LonLat[] = [];
    for (const p of path) {
      if (haversineM([p[0], p[1]], c.center) <= c.radiusM) run.push([p[0], p[1]]);
      else { if (run.length > 1) out.push({ path: run, blocked: c.condition === "blocked" }); run = []; }
    }
    if (run.length > 1) out.push({ path: run, blocked: c.condition === "blocked" });
  }
  return out;
}

export function InjectorMap({ tool, radiusKm, selected, onSelect, onPlace, onSite }: {
  tool: Tool; /** preview radius for the placing tools, km */ radiusKm: number; selected: string | null;
  onSelect: (id: string | null) => void; onPlace: (at: LonLat) => void; onSite: (site: Site) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const cursor = useRef<LonLat | null>(null);
  const props = useRef({ tool, radiusKm, selected, onSelect, onPlace, onSite });
  props.current = { tool, radiusKm, selected, onSelect, onPlace, onSite };

  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: STYLE, center: [25.24, 54.32], zoom: 9.6, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    m.on("style.load", () => {
      for (const layer of m.getStyle().layers ?? []) if (layer.type === "symbol") m.setPaintProperty(layer.id, "text-opacity", 0.4);
    });
    m.on("mousemove", (e) => { cursor.current = [e.lngLat.lng, e.lngLat.lat]; if (PLACES.includes(props.current.tool)) render(); });
    m.on("mouseout", () => { cursor.current = null; render(); });
    m.on("click", (e) => {
      const p = props.current, at: LonLat = [e.lngLat.lng, e.lngLat.lat];
      if (PLACES.includes(p.tool)) p.onPlace(at);
      if (p.tool === "request") {
        const { sites } = useStore.getState();
        const near = sites.filter((s) => s.kind !== "forward_support_point")
          .map((s) => ({ s, d: Math.hypot((s.pos[0] - at[0]) * 0.58, s.pos[1] - at[1]) })).sort((a, b) => a.d - b.d)[0];
        if (near && near.d < 0.06) p.onSite(near.s);
      }
    });
    const o = new MapboxOverlay({ interleaved: false, layers: [] });
    m.addControl(o);
    map.current = m; overlay.current = o;
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current!);

    function render() {
      const { vehicles, truth, sites, plan, t, scenario, truthEnv, routes } = useStore.getState();
      const p = props.current;
      const real = vehicles.map((v) => trueState(v, truth));
      // robots the operator has lost: show where the operator thinks they are
      const blind = vehicles.filter((v) => !v.contact).map((v) => ({ v, real: real.find((r) => r.id === v.id)! }));
      const zones: Zone[] = plan?.zones.filter((z) => z.active) ?? [];
      const env = truthEnv;
      const cells = env?.weather ?? [];
      const global = cells.find((c) => !c.center);
      // wind arrows on a grid: each shows the wind at that point (area cells override the whole-map weather)
      const arrows: { at: LonLat; w: WeatherCell }[] = [];
      if (env) for (let lon: number = WIND_GRID.lon[0]; lon <= WIND_GRID.lon[1]; lon += WIND_GRID.lon[2])
        for (let lat: number = WIND_GRID.lat[0]; lat <= WIND_GRID.lat[1]; lat += WIND_GRID.lat[2]) {
          const w = weatherAt(env, [lon, lat]);
          if (w.windKmh >= 3) arrows.push({ at: [lon, lat], w });
        }
      const roadConds = env?.roads ?? [];
      const stretches = damagedStretches(roadConds, routes);
      const tint = PREVIEW[p.tool] ?? RED;
      const lkp = (v: VehicleState) => (scenario ? `LKP ${Math.round((t - v.lastContact) / 60)}m` : "LKP");
      o.setProps({
        getCursor: () => (p.tool === "select" ? "default" : "crosshair"),
        layers: [
          new ScatterplotLayer<WeatherCell>({
            id: "wx-global", data: global && (global.rain || global.fog) ? [global] : [], getPosition: () => [25.25, 54.3], getRadius: 60_000,
            getFillColor: (c) => wxFill(c), stroked: false, updateTriggers: { getFillColor: [global?.rain, global?.fog] },
          }),
          new ScatterplotLayer<WeatherCell>({
            id: "wx-areas", data: cells.filter((c) => c.center), getPosition: (c) => c.center!, getRadius: (c) => c.radiusM ?? 10_000,
            getFillColor: (c) => wxFill(c), getLineColor: [120, 175, 240, 200], stroked: true, lineWidthUnits: "pixels", getLineWidth: 1.5,
            updateTriggers: { getFillColor: t },
          }),
          new TextLayer<{ at: LonLat; w: WeatherCell }>({
            id: "wind", data: arrows, getPosition: (d) => d.at, getText: () => "→",
            // the arrow points where the wind blows TO; TextLayer angles are counter-clockwise from east
            getAngle: (d) => 90 - ((d.w.windFromDeg + 180) % 360), getSize: (d) => 10 + Math.min(14, d.w.windKmh / 4),
            getColor: (d) => (d.w.windKmh > 40 ? [255, 160, 70, 220] : [170, 200, 235, 150]), fontFamily: "IBM Plex Mono, monospace", characterSet: ["→"],
            updateTriggers: { getAngle: t, getSize: t, getColor: t },
          }),
          new TextLayer<WeatherCell>({
            id: "wx-labels", data: cells.filter((c) => c.center), getPosition: (c) => c.center!, getText: (c) => `${c.name.toUpperCase()} · ${Math.round(c.windKmh)} KM/H${c.rain ? c.rain === 2 ? " · HEAVY RAIN" : " · RAIN" : ""}${c.fog ? " · FOG" : ""}`,
            getSize: 11, getColor: [190, 215, 245, 255], fontFamily: "IBM Plex Mono, monospace", fontWeight: 700, characterSet: "auto",
            background: true, getBackgroundColor: [8, 20, 40, 220], backgroundPadding: [5, 2], updateTriggers: { getText: t },
          }),
          new ScatterplotLayer<RoadCondition>({
            id: "road-conds", data: roadConds, getPosition: (c) => c.center, getRadius: (c) => c.radiusM, stroked: true, lineWidthUnits: "pixels", getLineWidth: 2,
            getFillColor: (c) => (c.condition === "blocked" ? [...RED, 40] : [255, 140, 40, 34]), getLineColor: (c) => (c.condition === "blocked" ? [...RED, 230] : [255, 140, 40, 220]),
          }),
          new PathLayer<{ path: LonLat[]; blocked: boolean }>({
            id: "road-stretches", data: stretches, getPath: (d) => d.path, getWidth: 5, widthUnits: "pixels", capRounded: true,
            getColor: (d) => (d.blocked ? [...RED, 255] : [255, 140, 40, 255]),
          }),
          new TextLayer<RoadCondition>({
            id: "road-labels", data: roadConds, getPosition: (c) => c.center, getText: (c) => `${c.condition === "blocked" ? "BLOCKED" : "DAMAGED"} · ${c.name.toUpperCase()}`,
            getSize: 11, getColor: [255, 190, 170, 255], fontFamily: "IBM Plex Mono, monospace", fontWeight: 700, characterSet: "auto", getPixelOffset: [0, -18],
            background: true, getBackgroundColor: [40, 8, 10, 220], backgroundPadding: [5, 2],
          }),
          new ScatterplotLayer<Zone>({
            id: "zones", data: zones, getPosition: (z) => z.center, getRadius: (z) => z.radiusM, filled: true, stroked: true,
            getFillColor: [...RED, 34], getLineColor: [...RED, 210], lineWidthUnits: "pixels", getLineWidth: 2,
          }),
          new TextLayer<Zone>({
            id: "zone-labels", data: zones, getPosition: (z) => z.center, getText: (z) => z.name.split("·")[0].trim().toUpperCase(),
            getSize: 11, getColor: [255, 160, 150, 255], fontFamily: "IBM Plex Mono, monospace", fontWeight: 700, characterSet: "auto",
            background: true, getBackgroundColor: [40, 8, 10, 220], backgroundPadding: [5, 2],
          }),
          new ScatterplotLayer<LonLat>({
            id: "place-preview", data: PLACES.includes(p.tool) && cursor.current ? [cursor.current] : [], getPosition: (d) => d, getRadius: p.radiusKm * 1000,
            filled: true, stroked: true, getFillColor: [...tint, 22], getLineColor: [...tint, 255], lineWidthUnits: "pixels", getLineWidth: 2,
            updateTriggers: { getRadius: p.radiusKm, getFillColor: p.tool, getLineColor: p.tool },
          }),
          new IconLayer<Site>({
            id: "sites", data: sites, getPosition: (s) => s.pos, getIcon: (s) => siteIcon(s), getSize: (s) => iconPx(siteIcon(s)), sizeUnits: "pixels",
            pickable: p.tool === "request", onClick: (i) => { if (i.object && i.object.kind !== "forward_support_point") p.onSite(i.object); },
          }),
          new LineLayer<(typeof blind)[number]>({
            id: "lkp-gap", data: blind, getSourcePosition: (d) => d.v.pos, getTargetPosition: (d) => d.real.pos,
            getColor: [255, 160, 150, 170], getWidth: 1.5, widthUnits: "pixels",
          }),
          new IconLayer<VehicleState>({
            id: "lkp-ghosts", data: blind.map((d) => d.v), getPosition: (v) => v.pos, getIcon: (v) => vehicleIcon(v, false, lkp(v)),
            getSize: (v) => iconPx(vehicleIcon(v, false, lkp(v))), sizeUnits: "pixels", opacity: 0.35, updateTriggers: { getIcon: t },
          }),
          new ScatterplotLayer<VehicleState>({
            id: "selected", data: real.filter((v) => v.id === p.selected), getPosition: (v) => v.pos, getRadius: 22, radiusUnits: "pixels",
            filled: false, stroked: true, getLineColor: [...RED, 255], lineWidthUnits: "pixels", getLineWidth: 2,
          }),
          new IconLayer<VehicleState>({
            id: "truth", data: real, pickable: true, getPosition: (v) => v.pos,
            getIcon: (v) => vehicleIcon({ ...v, contact: true }, v.id === p.selected), getSize: (v) => iconPx(vehicleIcon({ ...v, contact: true }, v.id === p.selected)),
            sizeUnits: "pixels", onClick: (i) => p.tool === "select" && p.onSelect(i.object ? i.object.id : null),
            updateTriggers: { getIcon: [t, p.selected], getSize: [t, p.selected] },
          }),
        ],
      });
    }
    render();
    void symbolFontReady.then(render);
    const unsub = useStore.subscribe(render);
    const tick = setInterval(render, 250); // tool / selection changes between store updates
    return () => { unsub(); clearInterval(tick); ro.disconnect(); m.remove(); };
  }, []);

  return <div ref={el} className="ij-map" />;
}
