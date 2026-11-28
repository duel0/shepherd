// INJECTOR ENGINE · ENVIRONMENT tab: weather (whole map or an area placed on the map), river current, road damage,
// presets, and the list of active conditions with a ✕ to clear each. The operator does NOT see these directly:
// SHEPHERD learns about them from the next forecast (every 10 min) or when a vehicle or recon reports them.
import type { Injection, LonLat, RoutePath } from "@shepherd/shared";
import { CALM_WEATHER, describeWeather, haversineM } from "@shepherd/shared";
import { useStore } from "../store";

export interface WeatherDraft { windKmh: number; windFromDeg: number; rain: 0 | 1 | 2; fog: boolean; temperatureC: number }
export interface RoadDraft { condition: "rough" | "blocked"; radiusM: number }

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg: number) => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Where a moving rover's route crosses a river: the natural place for "bridge out". Falls back to a point ahead on a route. */
export function bridgeOnRoute(routes: Record<string, RoutePath>, waterways: Record<string, LonLat[]>): { at: LonLat; vehicle: string } | null {
  const river = Object.values(waterways).flat();
  let ahead: { at: LonLat; vehicle: string } | null = null;
  for (const [vehicle, path] of Object.entries(routes)) {
    if (!vehicle.startsWith("ROVER") || path.length < 2) continue;
    for (let i = 5; i < path.length; i += 2) {
      const p: LonLat = [path[i][0], path[i][1]];
      if (river.some((q) => haversineM(p, q) < 60)) return { at: p, vehicle };
    }
    if (!ahead && path.length > 40) ahead = { at: [path[Math.floor(path.length / 2)][0], path[Math.floor(path.length / 2)][1]], vehicle };
  }
  return ahead;
}

export function EnvironmentPane({ wx, setWx, road, setRoad, areaKm, setAreaKm, tool, setTool, inject, note }: {
  wx: WeatherDraft; setWx: (w: WeatherDraft) => void;
  road: RoadDraft; setRoad: (r: RoadDraft) => void;
  areaKm: number; setAreaKm: (n: number) => void;
  tool: string; setTool: (t: "select" | "weather" | "road") => void;
  inject: (i: Injection, text: string) => void; note: (text: string) => void;
}) {
  const env = useStore((s) => s.truthEnv);
  const known = useStore((s) => s.plan?.environment);
  const routes = useStore((s) => s.routes);
  const waterways = useStore((s) => s.waterways);
  const rivers = Object.keys(waterways);

  const wxText = `${wx.windKmh} km/h from ${compass(wx.windFromDeg)}${wx.rain ? wx.rain === 2 ? ", heavy rain" : ", light rain" : ""}${wx.fog ? ", fog" : ""}, ${wx.temperatureC} °C`;
  const applyMap = () => inject({ kind: "weather", ...wx }, `Weather (whole map): ${wxText}`);

  const presets: { name: string; desc: string; run: () => void }[] = [
    { name: "Storm front", desc: "A 12 km storm cell west of the corridor: 50 km/h wind from the west, heavy rain (unpaved roads turn to mud, multirotors grounded).", run: () =>
      inject({ kind: "weather", name: "Storm front", center: [25.17, 54.33], radiusM: 12_000, windKmh: 50, windFromDeg: 270, rain: 2, fog: false, temperatureC: 4 }, "Preset: storm front (12 km, 50 km/h W, heavy rain)") },
    { name: "Fog bank at dawn", desc: "Fog over the whole map, light wind, −3 °C: camera footprints shrink, batteries drain faster.", run: () =>
      inject({ kind: "weather", windKmh: 6, windFromDeg: 200, rain: 0, fog: true, temperatureC: -3 }, "Preset: fog bank at dawn (whole map)") },
    { name: "Spring flood", desc: "The river runs at 12 km/h and light rain falls everywhere: boats slow upstream, tracks get slippery.", run: () => {
      for (const r of rivers) inject({ kind: "river-current", waterway: r, currentKmh: 12 }, `Preset: spring flood (${r} 12 km/h)`);
      inject({ kind: "weather", rain: 1 }, "Preset: spring flood (light rain)");
    } },
    { name: "Bridge out", desc: "A bridge or road on a rover's current route is cut. The rover finds out when it gets there, unless recon sees it first.", run: () => {
      const b = bridgeOnRoute(routes, waterways);
      if (!b) { note("Bridge out: no rover is driving a route"); return; }
      inject({ kind: "road-condition", center: b.at, radiusM: 150, condition: "blocked", name: "bridge out" }, `Preset: bridge out on ${b.vehicle}'s route`);
    } },
  ];

  const globalWx = env?.weather.find((c) => !c.center);
  const areas = env?.weather.filter((c) => c.center) ?? [];
  const isCalm = !globalWx || (globalWx.windKmh === CALM_WEATHER.windKmh && !globalWx.rain && !globalWx.fog && globalWx.temperatureC === CALM_WEATHER.temperatureC);
  const knows = (id: string) => !!known && (known.weather.some((c) => c.id === id) || known.roads.some((r) => r.id === id));

  return (
    <section className="ij-pane ij-env">
      <div className="ij-h">WEATHER</div>
      <label className="ij-slider mono">WIND <input type="range" min={0} max={80} step={2} value={wx.windKmh} onChange={(e) => setWx({ ...wx, windKmh: Number(e.target.value) })} /> <b>{wx.windKmh} km/h</b></label>
      <div className="ij-field"><span className="mono">FROM</span>
        <div className="ij-seg mono">{DIRS.map((d, i) => <button key={d} className={compass(wx.windFromDeg) === d ? "on" : ""} onClick={() => setWx({ ...wx, windFromDeg: i * 45 })}>{d}</button>)}</div>
      </div>
      <div className="ij-field"><span className="mono">RAIN</span>
        <div className="ij-seg mono">{(["NONE", "LIGHT", "HEAVY"] as const).map((r, i) => <button key={r} className={wx.rain === i ? "on" : ""} onClick={() => setWx({ ...wx, rain: i as 0 | 1 | 2 })}>{r}</button>)}</div>
      </div>
      <div className="ij-row2">
        <label className="mono"><input type="checkbox" checked={wx.fog} onChange={(e) => setWx({ ...wx, fog: e.target.checked })} /> FOG</label>
        <label className="ij-slider mono">TEMP <input type="range" min={-20} max={25} value={wx.temperatureC} onChange={(e) => setWx({ ...wx, temperatureC: Number(e.target.value) })} /> <b>{wx.temperatureC} °C</b></label>
      </div>
      <div className="ij-row2">
        <button className="btn inj" onClick={applyMap}>WHOLE MAP</button>
        <button className={`btn ${tool === "weather" ? "ok" : "inj"}`} onClick={() => setTool(tool === "weather" ? "select" : "weather")}>{tool === "weather" ? "CLICK THE MAP…" : "PLACE AREA ON MAP"}</button>
        <label className="ij-slider mono"><input type="range" min={2} max={25} value={areaKm} onChange={(e) => setAreaKm(Number(e.target.value))} /> <b>{areaKm} km</b></label>
      </div>
      {wx.windKmh > 40 && <small className="muted">Above 40 km/h multirotors are grounded; above 55 km/h VTOLs too.</small>}

      <div className="ij-h">RIVER</div>
      {rivers.map((r) => {
        const cur = env?.rivers.find((x) => x.waterway === r)?.currentKmh ?? 2;
        return (
          <div key={r} className="ij-row2">
            <label className="ij-slider mono">{r.toUpperCase()} <input type="range" min={0} max={15} value={cur} onChange={(e) => inject({ kind: "river-current", waterway: r, currentKmh: Number(e.target.value) }, `River ${r}: current ${e.target.value} km/h`)} /> <b>{cur} km/h</b></label>
            <button className="btn inj small" onClick={() => inject({ kind: "river-current", waterway: r, currentKmh: 12 }, `River ${r}: flood (12 km/h)`)}>FLOOD</button>
            <button className="btn small" onClick={() => inject({ kind: "river-current", waterway: r, currentKmh: 2 }, `River ${r}: normal (2 km/h)`)}>NORMAL</button>
          </div>
        );
      })}

      <div className="ij-h">ROADS</div>
      <div className="ij-row2">
        <div className="ij-seg mono">
          <button className={road.condition === "rough" ? "on" : ""} onClick={() => setRoad({ ...road, condition: "rough" })}>DAMAGED</button>
          <button className={road.condition === "blocked" ? "on p1" : ""} onClick={() => setRoad({ ...road, condition: "blocked" })}>BLOCKED</button>
        </div>
        <label className="ij-slider mono"><input type="range" min={100} max={1500} step={50} value={road.radiusM} onChange={(e) => setRoad({ ...road, radiusM: Number(e.target.value) })} /> <b>{road.radiusM} m</b></label>
      </div>
      <button className={`btn ${tool === "road" ? "ok" : "inj"}`} onClick={() => setTool(tool === "road" ? "select" : "road")}>{tool === "road" ? "CLICK A ROAD ON THE MAP…" : road.condition === "blocked" ? "MARK A CRATER / BRIDGE OUT" : "MARK A DAMAGED STRETCH"}</button>

      <div className="ij-h">ACTIVE CONDITIONS <span className="muted">· ✓ = operator knows</span></div>
      {isCalm && !areas.length && !env?.roads.length && <div className="muted">Calm forecast weather, no road damage.</div>}
      <div className="ij-conds mono">
        {globalWx && !isCalm && (
          <button onClick={() => inject({ kind: "clear-weather", id: globalWx.id }, "Weather (whole map): back to calm")} title="Back to the calm forecast">
            WX · WHOLE MAP · {describeWeather(globalWx)} {knows(globalWx.id) ? "✓" : ""} ✕
          </button>
        )}
        {areas.map((c) => (
          <button key={c.id} onClick={() => inject({ kind: "clear-weather", id: c.id }, `Clear weather: ${c.name}`)} title="Clear this weather cell">
            WX · {c.name.toUpperCase()} · {describeWeather(c)} {knows(c.id) ? "✓" : ""} ✕
          </button>
        ))}
        {env?.rivers.filter((r) => r.currentKmh !== 2).map((r) => (
          <button key={r.waterway} onClick={() => inject({ kind: "river-current", waterway: r.waterway, currentKmh: 2 }, `River ${r.waterway}: normal`)} title="Back to normal current">
            ≈ {r.waterway.toUpperCase()} {r.currentKmh} km/h ✕
          </button>
        ))}
        {env?.roads.map((r) => (
          <button key={r.id} className={r.condition} onClick={() => inject({ kind: "clear-road-condition", id: r.id }, `Road cleared: ${r.name}`)} title="Repair this road">
            {r.condition === "blocked" ? "BLOCKED" : "DAMAGED"} · {r.name.toUpperCase()} {knows(r.id) ? "✓" : ""} ✕
          </button>
        ))}
      </div>

      <div className="ij-h">PRESETS</div>
      {presets.map((p) => (
        <div key={p.name} className="ij-card">
          <div className="ij-card-h"><b>{p.name}</b></div>
          <p>{p.desc}</p>
          <button className="btn inj" onClick={p.run}>FIRE</button>
        </div>
      ))}
    </section>
  );
}
