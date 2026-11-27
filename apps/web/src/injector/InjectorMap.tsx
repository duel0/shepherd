// Exercise-control map: ground truth (where the robots really are) over the operator's picture
// (last known positions of robots the operator has lost). Click to place jamming or pick a destination.
import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, LineLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { LonLat, Site, VehicleState, Zone } from "@shepherd/shared";
import { useStore } from "../store";
import { iconPx, siteIcon, symbolFontReady, vehicleIcon } from "../symbols";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const RED: [number, number, number] = [255, 77, 61];

export type Tool = "select" | "jam" | "request";

/** The operator's report merged with ground truth: what the robot is really doing. */
export function trueState(v: VehicleState, truth: ReturnType<typeof useStore.getState>["truth"]): VehicleState {
  const t = truth.find((x) => x.id === v.id);
  if (!t) return v;
  return { ...v, pos: t.pos, energy: t.energy, status: t.status, faults: t.faults, link: t.link, contact: t.link >= 0.05 && !t.depleted };
}

export function InjectorMap({ tool, radiusKm, selected, onSelect, onPlace, onSite }: {
  tool: Tool; radiusKm: number; selected: string | null;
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
    m.on("mousemove", (e) => { cursor.current = [e.lngLat.lng, e.lngLat.lat]; if (props.current.tool === "jam") render(); });
    m.on("mouseout", () => { cursor.current = null; render(); });
    m.on("click", (e) => {
      const p = props.current, at: LonLat = [e.lngLat.lng, e.lngLat.lat];
      if (p.tool === "jam") p.onPlace(at);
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
      const { vehicles, truth, sites, plan, t, scenario } = useStore.getState();
      const p = props.current;
      const real = vehicles.map((v) => trueState(v, truth));
      // robots the operator has lost: show where the operator thinks they are
      const blind = vehicles.filter((v) => !v.contact).map((v) => ({ v, real: real.find((r) => r.id === v.id)! }));
      const zones: Zone[] = plan?.zones.filter((z) => z.active) ?? [];
      const lkp = (v: VehicleState) => (scenario ? `LKP ${Math.round((t - v.lastContact) / 60)}m` : "LKP");
      o.setProps({
        getCursor: () => (p.tool === "select" ? "default" : "crosshair"),
        layers: [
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
            id: "jam-preview", data: p.tool === "jam" && cursor.current ? [cursor.current] : [], getPosition: (d) => d, getRadius: p.radiusKm * 1000,
            filled: true, stroked: true, getFillColor: [...RED, 22], getLineColor: [...RED, 255], lineWidthUnits: "pixels", getLineWidth: 2,
            updateTriggers: { getRadius: p.radiusKm },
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
