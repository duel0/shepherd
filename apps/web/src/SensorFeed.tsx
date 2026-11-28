// Simulated onboard camera: a second MapLibre camera rides with the selected vehicle over
// real satellite imagery (and terrain, for aircraft), rendered as EO, IR white-hot or NV green,
// from a gimbal (UAVs) or a mast a few metres up looking at the horizon (UGVs, USVs),
// with a targeting HUD. Other vehicles show up as hot spots.
import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { destination, haversineM, type VehicleState, type VehicleType } from "@shepherd/shared";
import { useStore } from "./store";
import { BASEMAP_STYLE, DEM_SOURCE, SATELLITE_SOURCE } from "./tiles";
import { hdg3, mgrs } from "./format";
import { simDate, zuluHms } from "./time";

type SensorMode = "eo" | "ir" | "nv";

/** Water: dark in daylight EO; in white-hot IR at night water holds heat and reads bright. */
const RIVER_COLOR: Record<SensorMode, string> = { eo: "#4d7f93", ir: "#d8dde0", nv: "#c4d2cc" };

/** Camera geometry per platform: pitch (deg from nadir), zoom, look-ahead distance (m).
 *  `eye` cameras sit a few metres above the vehicle looking at the horizon: the map centre is
 *  placed so that MapLibre's camera position lands on the vehicle itself (see follow loop). */
const CAMERA: Record<VehicleType, { pitch: number; zoom: number; ahead: number; name: string; eye?: boolean }> = {
  "uav.vtol": { pitch: 58, zoom: 15.6, ahead: 420, name: "EO/IR GIMBAL" },
  "uav.multirotor": { pitch: 48, zoom: 16, ahead: 180, name: "EO/IR GIMBAL" },
  "ugv.tracked": { pitch: 84, zoom: 19.3, ahead: 250, name: "MAST DRIVE CAM", eye: true },
  "usv.surface": { pitch: 85, zoom: 19.5, ahead: 400, name: "MAST EO CAM", eye: true },
};

/** Night sky with horizon haze for eye-level cameras. */
const SKY = {
  "sky-color": "#16232d", "horizon-color": "#56666e", "fog-color": "#3e4b52",
  "sky-horizon-blend": 0.55, "horizon-fog-blend": 0.75, "fog-ground-blend": 0.3, "atmosphere-blend": 0,
};

/** Metres per screen pixel at a zoom level (MapLibre uses 512 px tiles). */
const metresPerPx = (zoom: number, lat: number) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

export function SensorFeed({ inline = false }: { inline?: boolean }) {
  const v = useStore((s) => s.vehicles.find((x) => x.id === s.selectedId));
  const twinOn = useStore((s) => s.twinOn);
  const setTwinOn = useStore((s) => s.setTwinOn);
  const [mode, setMode] = useState<SensorMode>("ir");
  const [big, setBig] = useState(false);
  const selectedId = useStore((s) => s.selectedId);
  // Default sensor per platform: thermal from the air, daylight EO on the ground and water.
  useEffect(() => {
    const t = useStore.getState().vehicles.find((x) => x.id === selectedId)?.type;
    setMode(t?.startsWith("uav") ? "ir" : "eo");
  }, [selectedId]);
  if (!v) return null;
  return (
    <div className={`sfeed ${inline ? "inline" : ""} ${big ? "big" : ""}`}>
      <div className="sfeed-bar">
        <span className="mono">{v.id} · {CAMERA[v.type].name}</span>
        <span className="sfeed-modes">
          {(["eo", "ir", "nv"] as SensorMode[]).map((m) => (
            <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>{m.toUpperCase()}</button>
          ))}
          <button className={twinOn ? "on" : ""} onClick={() => setTwinOn(!twinOn)} title="Show the 3D model of this vehicle on the map">3D</button>
          {!inline && <button onClick={() => setBig(!big)} title="Resize">{big ? "▭" : "⛶"}</button>}
        </span>
      </div>
      {v.contact ? <FeedView key={v.id} id={v.id} mode={mode} /> : <NoSignal v={v} />}
    </div>
  );
}

function FeedView({ id, mode }: { id: string; mode: SensorMode }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    const m = map.current;
    if (m && m.isStyleLoaded() && m.getLayer("river")) m.setPaintProperty("river", "line-color", RIVER_COLOR[mode]);
  }, [mode]);
  const camTarget = useRef<{ pos: [number, number]; bearing: number; cam: (typeof CAMERA)[VehicleType] } | null>(null);
  const smooth = useRef<{ pos: [number, number]; bearing: number } | null>(null);
  const v = useStore((s) => s.vehicles.find((x) => x.id === id));
  const start = useStore((s) => s.scenario?.start);
  const t = useStore((s) => s.t);

  useEffect(() => {
    const first = useStore.getState().vehicles.find((x) => x.id === id);
    if (!first) return;
    const cam = CAMERA[first.type];
    // Schematic local terrain by default; real imagery is an explicit online option.
    const onlineImagery = import.meta.env.VITE_ONLINE_IMAGERY === "true";
    const m = new maplibregl.Map({
      container: el.current!,
      style: onlineImagery ? {
        version: 8,
        sources: { sat: SATELLITE_SOURCE, dem: DEM_SOURCE },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": "#1a1d1a" } },
          { id: "sat", type: "raster", source: "sat", paint: { "raster-fade-duration": 0 } },
        ],
        // Terrain only for aircraft: close to the ground the DEM mesh produces spikes, and
        // the corridor is flat enough that imagery alone reads correctly at eye level.
        ...(first.type.startsWith("uav") ? { terrain: { source: "dem", exaggeration: 1 } } : { sky: SKY }),
      } : BASEMAP_STYLE,
      center: destination(first.pos, first.hdg, cam.ahead),
      zoom: cam.zoom,
      pitch: cam.pitch,
      bearing: first.hdg,
      maxPitch: 85,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
    });
    m.on("load", () => {
      if (!onlineImagery) {
        m.addSource("dem", DEM_SOURCE);
        if (first.type.startsWith("uav")) m.setTerrain({ source: "dem", exaggeration: 1 });
        else m.setSky(SKY);
      }
      // River channel: imagery barely shows a 25 m river, so draw it (width in metres, ≈0.7 m/px at z17).
      const rivers = useStore.getState().waterways;
      m.addSource("rivers", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: Object.entries(rivers).map(([name, path]) => ({ type: "Feature", properties: { name }, geometry: { type: "LineString", coordinates: path } })),
        },
      });
      m.addLayer({
        id: "river", type: "line", source: "rivers",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": RIVER_COLOR[modeRef.current],
          "line-width": ["interpolate", ["exponential", 2], ["zoom"], 10, 0.3, 17, 36, 20, 288],
          "line-blur": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 17, 6],
          "line-opacity": 0.92,
        },
      });
      // Other vehicles as hot spots (they are warm engines in IR).
      m.addSource("others", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "others-glow", type: "circle", source: "others", paint: { "circle-radius": 9, "circle-color": "#ffffff", "circle-blur": 1, "circle-opacity": 0.8 } });
      m.addLayer({ id: "others-core", type: "circle", source: "others", paint: { "circle-radius": 3, "circle-color": "#ffffff" } });
    });
    // Smooth follow: every frame, move the camera a fraction of the way to the latest target.
    let raf = 0;
    const follow = () => {
      const tgt = camTarget.current;
      if (tgt) {
        // Smooth the vehicle pose, then derive where the map centre must be.
        const k = 0.2;
        const sm = smooth.current ?? { pos: tgt.pos, bearing: tgt.bearing };
        sm.pos = [sm.pos[0] + (tgt.pos[0] - sm.pos[0]) * k, sm.pos[1] + (tgt.pos[1] - sm.pos[1]) * k];
        sm.bearing += ((((tgt.bearing - sm.bearing + 540) % 360) - 180) * k);
        smooth.current = sm;
        const cam = tgt.cam;
        // Eye cameras: centre = vehicle + horizontal distance from MapLibre's camera to its centre,
        // which puts the camera directly above the vehicle at (distance × cos pitch) metres.
        const ahead = cam.eye
          ? m.transform.cameraToCenterDistance * metresPerPx(cam.zoom, sm.pos[1]) * Math.sin((cam.pitch * Math.PI) / 180)
          : cam.ahead;
        m.jumpTo({ center: destination(sm.pos, sm.bearing, ahead), bearing: sm.bearing, pitch: cam.pitch, zoom: cam.zoom });
      }
      raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    map.current = m;
    if (import.meta.env.DEV) (window as unknown as { __feed: maplibregl.Map }).__feed = m;
    return () => { cancelAnimationFrame(raf); map.current = null; m.remove(); };
  }, [id]);

  // Follow the vehicle: camera looks along its heading, a fixed distance ahead.
  useEffect(() => {
    const m = map.current;
    if (!m || !v) return;
    const cam = CAMERA[v.type];
    camTarget.current = { pos: v.pos, bearing: v.hdg, cam };
    const src = m.getSource("others") as maplibregl.GeoJSONSource | undefined;
    if (src) {
      const others = useStore.getState().vehicles.filter((o) => o.id !== v.id && haversineM(o.pos, v.pos) < 3000);
      src.setData({
        type: "FeatureCollection",
        features: others.map((o) => ({ type: "Feature", properties: { id: o.id }, geometry: { type: "Point", coordinates: o.pos } })),
      });
    }
  }, [v]);

  if (!v) return null;
  const cam = CAMERA[v.type];
  const target = destination(v.pos, v.hdg, cam.ahead);
  const range = Math.hypot(cam.ahead, v.alt);
  return (
    <div className={`sfeed-view ${mode}`}>
      <div ref={el} className="sfeed-map" />
      {cam.eye && <OwnHull type={v.type} roll={v.imu.roll} />}
      <div className="sfeed-fx" />
      <FeedHud v={v} mode={mode} target={target} range={range} time={start ? zuluHms(simDate(start, t)) : ""} />
    </div>
  );
}

/** Camera off: video static and the time of the last frame. */
function NoSignal({ v }: { v: VehicleState }) {
  const start = useStore((s) => s.scenario?.start);
  return (
    <div className="sfeed-view nosignal">
      <div className="static" />
      <div className="nosignal-text">
        <b>NO SIGNAL</b>
        <span className="mono">{v.id} · last frame {start ? zuluHms(simDate(start, v.lastContact)) : ""}</span>
      </div>
    </div>
  );
}

/** The vehicle's own bow / front deck in the bottom of a mast camera's frame. Rolls with the IMU. */
function OwnHull({ type, roll }: { type: VehicleType; roll: number }) {
  return (
    <svg className="own-hull" viewBox="0 0 160 90" preserveAspectRatio="xMidYMax slice">
      <g transform={`rotate(${roll * 0.6} 80 120)`}>
        {type === "usv.surface" ? (
          <>
            <path d="M18 92 L72 70 Q80 66 88 70 L142 92 Z" fill="#20262a" />
            <path d="M30 92 L74 73 Q80 70 86 73 L130 92" fill="none" stroke="#3a4248" strokeWidth="0.8" />
            <path d="M80 67 V92" stroke="#2c3338" strokeWidth="0.6" />
            <rect x="76" y="80" width="8" height="4" fill="#3a4248" />
          </>
        ) : (
          <>
            <path d="M0 92 L0 82 L40 78 L120 78 L160 82 L160 92 Z" fill="#262c25" />
            <path d="M40 78 L120 78" stroke="#4a5240" strokeWidth="0.8" />
            <rect x="54" y="80" width="10" height="3" fill="#3b4236" /><rect x="96" y="80" width="10" height="3" fill="#3b4236" />
          </>
        )}
      </g>
    </svg>
  );
}

function FeedHud({ v, mode, target, range, time }: {
  v: VehicleState; mode: SensorMode; target: [number, number]; range: number; time: string;
}) {
  // Heading tape: ±40° around the current heading.
  const ticks = [];
  for (let d = Math.ceil((v.hdg - 40) / 5) * 5; d <= v.hdg + 40; d += 5) ticks.push(d);
  const x = (d: number) => 80 + (d - v.hdg) * 0.9;
  const air = v.type.startsWith("uav");
  const modeLabel = { eo: "EO · DAY", ir: "IR · WHT HOT", nv: "NV · GEN3" }[mode];
  return (
    <svg className="sfeed-hud" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid meet">
      {/* heading tape */}
      <g className="hud-tape">
        <line x1="40" y1="9" x2="120" y2="9" />
        {ticks.map((d) => (
          <g key={d}>
            <line x1={x(d)} x2={x(d)} y1={d % 30 === 0 ? 5 : 7} y2="9" />
            {d % 30 === 0 && <text x={x(d)} y="4" textAnchor="middle">{hdg3((d + 360) % 360)}</text>}
          </g>
        ))}
        <path d="M80 10 L78.5 12.5 L81.5 12.5 Z" className="fill" />
        <text x="80" y="17" textAnchor="middle" className="strong">{hdg3(v.hdg)}</text>
      </g>
      {/* horizon / roll reference for aircraft */}
      {air && (
        <g transform={`rotate(${-v.imu.roll} 80 45)`}>
          <line x1="50" y1="45" x2="66" y2="45" />
          <line x1="94" y1="45" x2="110" y2="45" />
        </g>
      )}
      {/* reticle */}
      <g className="hud-reticle">
        <line x1="80" y1="38" x2="80" y2="42.5" /><line x1="80" y1="47.5" x2="80" y2="52" />
        <line x1="73" y1="45" x2="77.5" y2="45" /><line x1="82.5" y1="45" x2="87" y2="45" />
        <path d="M70 37 h3 M70 37 v3 M90 37 h-3 M90 37 v3 M70 53 h3 M70 53 v-3 M90 53 h-3 M90 53 v-3" />
      </g>
      {/* left: speed / right: altitude */}
      <g className="hud-box">
        <rect x="16" y="40" width="20" height="10" />
        <text x="26" y="47" textAnchor="middle" className="strong">{v.spd.toFixed(0)}</text>
        <text x="26" y="38" textAnchor="middle">KM/H</text>
        <rect x="124" y="40" width="22" height="10" />
        <text x="135" y="47" textAnchor="middle" className="strong">{air ? v.alt : v.altMsl.toFixed(0)}</text>
        <text x="135" y="38" textAnchor="middle">{air ? "AGL M" : "MSL M"}</text>
        {air && <text x="135" y="55" textAnchor="middle">VS {v.vs >= 0 ? "+" : ""}{v.vs.toFixed(1)}</text>}
      </g>
      {/* corners */}
      <text x="3" y="25" className="strong">{v.id}</text>
      <text x="3" y="30">{modeLabel}</text>
      <text x="157" y="25" textAnchor="end" className="rec">● REC</text>
      <text x="157" y="30" textAnchor="end">{time}</text>
      <text x="3" y="80">TGT {mgrs(target)}</text>
      <text x="3" y="85">SLANT {(range / 1000).toFixed(2)} KM · R {v.imu.roll.toFixed(0)}° P {v.imu.pitch.toFixed(0)}°</text>
      <text x="157" y="85" textAnchor="end">{mgrs(v.pos)}</text>
    </svg>
  );
}
