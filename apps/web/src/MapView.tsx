import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, LineLayer, PathLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { LonLat, RoutePath, Site, VehicleState } from "@shepherd/shared";
import { history, LAYERS, useStore, type LayerKey } from "./store";
import { iconPx, siteIcon, symbolFontReady, vehicleIcon } from "./symbols";
import { HoverCard } from "./TelemetryPanel";
import { SensorFeed } from "./SensorFeed";
import { mgrs } from "./format";
import { tacticalLayers } from "./tactical";
import { simDate, zuluHm } from "./time";

import { DEM_SOURCE, EXAGGERATION } from "./tiles";

// Dev basemap (needs internet). Replaced by local PMTiles for the offline demo build.
const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
type RGB = [number, number, number];
type P3 = [number, number, number];
const ACCENT: RGB = [223, 184, 68];
const OK: RGB = [80, 212, 119];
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
    return () => m.remove();
  }, []);

  // 2D ↔ 3D: terrain, hillshade and a pitched camera.
  useEffect(() => {
    const m = map.current;
    if (!m || !m.isStyleLoaded()) return;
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
  }, [terrain3d]);

  // Rebuild deck layers on every store change (10 Hz ticks).
  useEffect(() => {
    const render = () => {
      const { vehicles, sites, routes, selectedId, select, setHover, t, terrain3d, scenario, graphics, zoom, layers } = useStore.getState();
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
      overlay.current?.setProps({
        layers: [
          // Tactical graphics sit under everything (2D only: they are not draped on terrain).
          ...tacticalLayers(graphics, sites.find((s) => s.kind === "forward_support_point")?.pos, zoom, !terrain3d, layers),
          new PathLayer<{ id: string; path: RoutePath; boat: boolean }>({
            id: "routes",
            data: routeData,
            getPath: (d) => d.path.map(([x, y, e]): P3 => [x, y, z(e) + (terrain3d ? 3 : 0)]),
            getColor: (d) => [...(d.boat ? INFO : ACCENT), d.id === selectedId ? 230 : d.boat ? 140 : 80],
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
            data: selected ? [selected, selected] : [],
            getPosition: pos,
            getRadius: (_, { index }) => 14 + ((pulse + index * 0.5) % 1) * 26,
            radiusUnits: "pixels",
            stroked: true,
            filled: false,
            billboard: true,
            getLineColor: (_, { index }) => [...ACCENT, Math.round(255 * (1 - ((pulse + index * 0.5) % 1)))],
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
            getIcon: (v) => vehicleIcon(v, v.id === selectedId, lkp(v)),
            getSize: (v) => iconPx(vehicleIcon(v, v.id === selectedId, lkp(v))),
            sizeUnits: "pixels",
            onClick: (info) => select(info.object ? info.object.id : null),
            onHover: (info) => setHover(info.object ? { id: info.object.id, x: info.x, y: info.y } : null),
            updateTriggers: { getIcon: [selectedId, t], getSize: [selectedId, t] }, // t: states change with ticks
          }),
        ],
        getCursor: ({ isHovering }) => (isHovering ? "pointer" : "crosshair"),
      });
    };
    render();
    symbolFontReady.then(render); // re-render once the monospace font is available
    return useStore.subscribe(render);
  }, []);

  // Fly to a vehicle when it is selected.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.selectedId && s.selectedId !== prev.selectedId) {
          const v = s.vehicles.find((x) => x.id === s.selectedId);
          if (v) map.current?.easeTo({ center: v.pos, zoom: Math.max(map.current.getZoom(), 11), duration: 800 });
        }
      }),
    [],
  );

  return (
    <div className="map-wrap">
      <div ref={el} className="map" />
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
      <SensorFeed />

      <HoverCard />
    </div>
  );
}
