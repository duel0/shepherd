import { useEffect, useRef } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { IconLayer, PathLayer } from "@deck.gl/layers";
import type { LonLat, Site, VehicleState } from "@shepherd/shared";
import { useStore } from "./store";
import { siteIcon, vehicleIcon } from "./symbols";

// Dev basemap (needs internet). Replaced by local PMTiles for the offline demo build.
const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
const ACCENT: [number, number, number] = [223, 184, 68];

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const overlay = useRef<MapboxOverlay | null>(null);
  const map = useRef<maplibregl.Map | null>(null);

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
    const o = new MapboxOverlay({ interleaved: false, layers: [] });
    m.addControl(o);
    map.current = m;
    overlay.current = o;
    return () => m.remove();
  }, []);

  // Re-render deck layers on every store change (10 Hz ticks).
  useEffect(() => {
    const render = () => {
      const { vehicles, sites, routes, selectedId, select } = useStore.getState();
      const routeData = Object.entries(routes).map(([id, path]) => ({ id, path }));
      overlay.current?.setProps({
        layers: [
          new PathLayer<{ id: string; path: LonLat[] }>({
            id: "routes",
            data: routeData,
            getPath: (d) => d.path,
            getColor: (d) => [...ACCENT, d.id === selectedId ? 230 : 90],
            getWidth: (d) => (d.id === selectedId ? 4 : 2),
            widthUnits: "pixels",
            updateTriggers: { getColor: selectedId, getWidth: selectedId },
          }),
          new IconLayer<Site>({
            id: "sites",
            data: sites,
            getPosition: (s) => s.pos,
            getIcon: (s) => siteIcon(s),
            getSize: (s) => siteIcon(s).height / 2,
            sizeUnits: "pixels",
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
            updateTriggers: { getIcon: selectedId, getSize: selectedId },
          }),
        ],
      });
    };
    render();
    return useStore.subscribe(render);
  }, []);

  // Fly to a vehicle when it is selected from the fleet list.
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

  return <div ref={el} className="map" />;
}
