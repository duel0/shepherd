import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, LineLayer, PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { LonLat, Site, VehicleState } from "@shepherd/shared";
import { history, useStore } from "./store";
import { siteIcon, vehicleIcon } from "./symbols";
import { HoverCard } from "./TelemetryPanel";
import { mgrs } from "./format";

// Dev basemap (needs internet). Replaced by local PMTiles for the offline demo build.
const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
type RGB = [number, number, number];
const ACCENT: RGB = [223, 184, 68];
const OK: RGB = [80, 212, 119];
const WARN: RGB = [240, 157, 36];
const CRIT: RGB = [193, 45, 48];
const INFO: RGB = [50, 132, 208];
const linkColor = (q: number): RGB => (q < 0.2 ? CRIT : q < 0.4 ? WARN : OK);
const TRAIL = 40; // samples ≈ 20 s of wall time

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const [cursor, setCursor] = useState<LonLat | null>(null);
  const [zoom, setZoom] = useState(9.7);

  useEffect(() => {
    const m = new maplibregl.Map({
      container: el.current!,
      style: STYLE,
      center: [25.22, 54.31],
      zoom: 9.7,
      attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    m.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    // Quieter basemap labels so callsigns and symbols stand out.
    m.on("style.load", () => {
      for (const layer of m.getStyle().layers ?? []) {
        if (layer.type === "symbol") m.setPaintProperty(layer.id, "text-opacity", 0.45);
      }
    });
    m.on("mousemove", (e) => setCursor([e.lngLat.lng, e.lngLat.lat]));
    m.on("mouseout", () => setCursor(null));
    m.on("zoom", () => setZoom(m.getZoom()));
    const o = new MapboxOverlay({ interleaved: false, layers: [] });
    m.addControl(o);
    map.current = m;
    overlay.current = o;
    return () => m.remove();
  }, []);

  // Rebuild deck layers on every store change (10 Hz ticks).
  useEffect(() => {
    const render = () => {
      const { vehicles, sites, routes, selectedId, select, setHover, t } = useStore.getState();
      const selected = vehicles.find((v) => v.id === selectedId);
      const trails = vehicles.map((v) => ({ id: v.id, path: (history.get(v.id) ?? []).slice(-TRAIL).map((s) => s.pos).concat([v.pos]) }));
      const links = vehicles.filter((v) => v.type === "ugv.tracked" && v.linkTo);
      const pulse = (performance.now() / 1200) % 1; // 0..1 every 1.2 s
      overlay.current?.setProps({
        layers: [
          new PathLayer<{ id: string; path: LonLat[] }>({
            id: "routes",
            data: Object.entries(routes).map(([id, path]) => ({ id, path })),
            getPath: (d) => d.path,
            getColor: (d) => [...ACCENT, d.id === selectedId ? 220 : 70],
            getWidth: (d) => (d.id === selectedId ? 3.5 : 1.8),
            widthUnits: "pixels",
            updateTriggers: { getColor: selectedId, getWidth: selectedId },
          }),
          new LineLayer<VehicleState>({
            id: "links",
            data: links,
            getSourcePosition: (v) => v.pos,
            getTargetPosition: (v) => v.linkTo!,
            getColor: (v) => [...linkColor(v.link), v.id === selectedId ? 200 : 60],
            getWidth: (v) => (v.id === selectedId ? 2 : 1),
            widthUnits: "pixels",
            updateTriggers: { getColor: [selectedId, t], getWidth: selectedId },
          }),
          new ScatterplotLayer<VehicleState>({
            id: "relay-orbits",
            data: vehicles.filter((v) => v.status === "orbiting"),
            getPosition: (v) => v.pos,
            getRadius: 600,
            stroked: true,
            filled: false,
            getLineColor: [...INFO, 120],
            lineWidthUnits: "pixels",
            getLineWidth: 1,
          }),
          new PathLayer<{ id: string; path: LonLat[] }>({
            id: "trails",
            data: trails,
            getPath: (d) => d.path,
            getColor: [235, 243, 247, 70],
            getWidth: 2,
            widthUnits: "pixels",
            capRounded: true,
            jointRounded: true,
          }),
          new IconLayer<Site>({
            id: "sites",
            data: sites,
            getPosition: (s) => s.pos,
            getIcon: (s) => siteIcon(s),
            getSize: (s) => siteIcon(s).height / 2,
            sizeUnits: "pixels",
          }),
          new ScatterplotLayer<VehicleState>({
            id: "select-pulse",
            data: selected ? [selected, selected] : [],
            getPosition: (v) => v.pos,
            getRadius: (_, { index }) => 14 + ((pulse + index * 0.5) % 1) * 26,
            radiusUnits: "pixels",
            stroked: true,
            filled: false,
            getLineColor: (_, { index }) => [...ACCENT, Math.round(255 * (1 - ((pulse + index * 0.5) % 1)))],
            lineWidthUnits: "pixels",
            getLineWidth: 2,
            updateTriggers: { getRadius: t, getLineColor: t },
          }),
          new IconLayer<VehicleState>({
            id: "vehicles",
            data: vehicles,
            pickable: true,
            getPosition: (v) => v.pos,
            getIcon: (v) => vehicleIcon(v, v.id === selectedId),
            getSize: (v) => vehicleIcon(v, v.id === selectedId).height / 2,
            sizeUnits: "pixels",
            onClick: (info) => select(info.object ? info.object.id : null),
            onHover: (info) => setHover(info.object ? { id: info.object.id, x: info.x, y: info.y } : null),
            updateTriggers: { getIcon: selectedId, getSize: selectedId },
          }),
        ],
        getCursor: ({ isHovering }) => (isHovering ? "pointer" : "crosshair"),
      });
    };
    render();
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
      </div>
      <HoverCard />
    </div>
  );
}
