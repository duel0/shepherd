import type React from "react";
import type { VehicleState } from "@shepherd/shared";
import { history, useStore } from "./store";
import { cardinal, duration, hdg3, km, latLon, level, mgrs, TYPE_LABEL } from "./format";
import { Attitude, Bars, Compass, Ring, Sparkline } from "./widgets";
import { ago, zuluHms, simDate } from "./time";
import { RadarScope, TerrainProfile, TiltDial, routeLengthM, trackSpeeds } from "./instruments";
import type { Sample } from "./store";
import { readiness } from "./military";
import { SensorFeed } from "./SensorFeed";
import { ControlBadge } from "./CoordinationPanel";

const COLOR = { ok: "var(--ok)", warn: "var(--warn)", crit: "var(--crit)" } as const;

export function TelemetryPanel() {
  const selectedId = useStore((s) => s.selectedId);
  const v = useStore((s) => s.vehicles.find((x) => x.id === s.selectedId));
  const select = useStore((s) => s.select);
  const start = useStore((s) => s.scenario?.start);
  if (!selectedId || !v) return null;

  const h = history.get(v.id) ?? [];
  const e = level(v.energy, 0.3, 0.2);
  const l = level(v.link, 0.4, 0.2);
  const air = v.type.startsWith("uav");

  return (
    <aside className={`panel telemetry ${v.contact ? "" : "is-offline"}`}>
      <header className="tele-head">
        <div>
          <div className="tele-callsign">{v.id}</div>
          <ControlBadge vehicle={v.id} />
          <div className="muted">{TYPE_LABEL[v.type]} · <span className={`rdy ${readiness(v)}`}>{readiness(v)}</span></div>
        </div>
        <span className={`pill ${v.contact ? v.status : "lost"}`}>{v.contact ? v.status.toUpperCase() : "NO CONTACT"}</span>
        <button className="close" onClick={() => select(null)} title="Close">✕</button>
      </header>

      {!v.contact && <OfflineBanner v={v} />}
      <StatusTags v={v} />
      <SensorFeed inline />

      <div className="tele-order">
        <span className="label">ORDER</span>
        <span>{v.order}</span>
        {v.remainingM !== undefined && v.status === "moving" && (
          <span className="mono muted">{km(v.remainingM)} · ETA {duration(v.etaS ?? 0)}</span>
        )}
      </div>

      {air ? <AirDash v={v} h={h} e={e} /> : v.type === "usv.surface" ? <SeaDash v={v} e={e} /> : <GroundDash v={v} e={e} />}

      <dl className="readouts">
        <dt>MGRS</dt><dd className="mono accent">{mgrs(v.pos)}</dd>
        <dt>WGS84</dt><dd className="mono">{latLon(v.pos)}</dd>
        <dt>TERRAIN</dt><dd className="mono">{v.ground.toFixed(0)} m MSL</dd>
        <dt>GNSS</dt><dd className="mono">{v.gnss.fix} · {v.gnss.sats} SV · HDOP {v.gnss.hdop.toFixed(2)}</dd>
        <dt>BATTERY</dt><dd className="mono">{v.power.voltage.toFixed(1)} V · {v.power.current.toFixed(0)} A · {v.power.tempC.toFixed(0)} °C</dd>
        <dt>IMU</dt><dd className="mono">ax {sign(v.imu.ax, 2)} ay {sign(v.imu.ay, 2)} az {v.imu.az.toFixed(2)} g</dd>
        <dt>LINK</dt>
        <dd className="mono">
          <Bars value={v.link} /> <span className={l}>{Math.round(v.link * 100)}%</span>
          <span className="muted"> {v.rssi} dBm · via {v.linkVia ?? "— NO LINK"}</span>
        </dd>
        {v.payload && (<><dt>PAYLOAD</dt><dd className="mono">{v.payload.kind.toUpperCase()} · {v.payload.kg} kg</dd></>)}
      </dl>

      <section className="trend">
        <div className="trend-head"><span className="label">ENERGY</span><span className="mono muted">last {h.length ? duration(h.at(-1)!.t - h[0].t) : "—"}</span></div>
        <Sparkline values={h.map((s) => s.energy)} color={COLOR[e]} />
        <div className="trend-head"><span className="label">SPEED</span></div>
        <Sparkline values={h.map((s) => s.spd)} max={air ? 80 : 25} color="var(--info)" />
        <div className="trend-head"><span className="label">LINK</span></div>
        <Sparkline values={h.map((s) => s.link)} color={COLOR[l]} />
      </section>

      <section className="feed">
        <div className="label">RAW TELEMETRY</div>
        <pre className="mono">
          {h.slice(-7).reverse().map((s) => feedLine(v, s, start)).join("\n")}
        </pre>
      </section>
    </aside>
  );
}

type Lvl = "ok" | "warn" | "crit";

const OFFLINE_REASON: Partial<Record<VehicleState["status"], string>> = {
  stranded: "Battery depleted · stranded",
  down: "Forced landing",
  "lost-link": "Lost link · holding position",
  rtb: "Lost link · returning to base",
};

function OfflineBanner({ v }: { v: VehicleState }) {
  const t = useStore((s) => s.t);
  const start = useStore((s) => s.scenario?.start);
  return (
    <div className="offline-banner">
      <div className="ob-title">NO CONTACT</div>
      <div className="mono">Last reported: {OFFLINE_REASON[v.status] ?? v.status}</div>
      <div className="mono muted">
        last data {start ? zuluHms(simDate(start, v.lastContact)) : ""} · {ago(t - v.lastContact)} ago · values below are frozen
      </div>
    </div>
  );
}

function EnergyCompass({ v, e, children }: { v: VehicleState; e: Lvl; children?: React.ReactNode }) {
  return (
    <div className="gauges">
      <figure>
        <Ring value={v.energy} color={COLOR[e]} label={`${Math.round(v.energy * 100)}%`} sub="ENERGY" />
      </figure>
      <figure>
        <Compass heading={v.hdg} />
        <figcaption className="mono">{hdg3(v.hdg)}° {cardinal(v.hdg)}</figcaption>
      </figure>
      {children}
    </div>
  );
}

/** Air: artificial horizon, flight data, altitude over terrain. */
function AirDash({ v, h, e }: { v: VehicleState; h: Sample[]; e: Lvl }) {
  return (
    <>
      <div className="domain-tag air">AIR · FLIGHT DATA</div>
      <EnergyCompass v={v} e={e}>
        <figure>
          <Attitude roll={v.imu.roll} pitch={v.imu.pitch} />
          <figcaption className="mono">R {sign(v.imu.roll)}° P {sign(v.imu.pitch)}°</figcaption>
        </figure>
      </EnergyCompass>
      <div className="flight mono">
        <div><span className="label">AIRSPEED</span><b>{v.spd.toFixed(0)}</b><i>km/h</i></div>
        <div><span className="label">ALT AGL</span><b>{v.alt}</b><i>m</i></div>
        <div><span className="label">ALT MSL</span><b>{v.altMsl.toFixed(0)}</b><i>m</i></div>
        <div><span className="label">V/S</span><b>{sign(v.vs, 1)}</b><i>m/s</i></div>
        <div><span className="label">TURN RATE</span><b>{sign(v.imu.yawRate)}</b><i>°/s</i></div>
        <div><span className="label">G-LOAD</span><b>{v.imu.az.toFixed(2)}</b><i>g</i></div>
      </div>
      <div className="trend-head"><span className="label">ALTITUDE PROFILE · MSL</span><span className="mono muted">terrain {v.ground.toFixed(0)} m</span></div>
      <TerrainProfile samples={h} />
    </>
  );
}

/** Ground: inclinometer against rollover limits, tracks, drive load, route progress. */
function GroundDash({ v, e }: { v: VehicleState; e: Lvl }) {
  const [tl, tr] = trackSpeeds(v);
  const total = routeLengthM(useStore.getState().routes[v.id]);
  const done = total && v.remainingM !== undefined ? 1 - v.remainingM / total : 0;
  const grade = Math.tan((v.imu.pitch * Math.PI) / 180) * 100;
  return (
    <>
      <div className="domain-tag ground">GROUND · MOBILITY</div>
      <EnergyCompass v={v} e={e}>
        <figure>
          <Ring value={v.spd / 25} color="var(--info)" label={v.spd.toFixed(0)} sub="KM/H" />
        </figure>
      </EnergyCompass>
      <div className="tilt-row">
        <TiltDial shape="ugvSide" angle={v.imu.pitch} rot={-v.imu.pitch} limit={30} label="PITCH" />
        <TiltDial shape="ugvRear" angle={v.imu.roll} limit={25} label="ROLL" />
      </div>
      <div className="flight mono">
        <div><span className="label">GRADE</span><b>{sign(grade)}</b><i>%</i></div>
        <div><span className="label">TRACK L</span><b>{tl.toFixed(1)}</b><i>km/h</i></div>
        <div><span className="label">TRACK R</span><b>{tr.toFixed(1)}</b><i>km/h</i></div>
        <div><span className="label">DRIVE</span><b>{v.power.current.toFixed(0)}</b><i>A</i></div>
        <div><span className="label">PACK TEMP</span><b>{v.power.tempC.toFixed(0)}</b><i>°C</i></div>
        <div><span className="label">PAYLOAD</span><b>{v.payload?.kg ?? 0}</b><i>kg</i></div>
      </div>
      {total > 0 && (
        <div className="progress">
          <div className="trend-head"><span className="label">ROUTE</span><span className="mono muted">{km(total * done)} / {km(total)}</span></div>
          <div className="bar big"><div className="fill ok" style={{ width: `${Math.max(0, Math.min(1, done)) * 100}%` }} /></div>
        </div>
      )}
    </>
  );
}

/** Sea: radar scope, heel and trim, speed and course in nautical units. */
function SeaDash({ v, e }: { v: VehicleState; e: Lvl }) {
  const others = useStore.getState().vehicles.filter((o) => o.id !== v.id);
  const t = useStore.getState().t;
  const depth = 2.6 + 0.9 * Math.sin(t / 37 + v.id.length) + 0.3 * Math.sin(t / 11); // simulated echo sounder
  return (
    <>
      <div className="domain-tag sea">SEA · NAVIGATION</div>
      <div className="sea-row">
        <RadarScope self={v} others={others} />
        <div className="sea-tilts">
          <TiltDial shape="boatRear" angle={v.imu.roll} limit={20} label="HEEL" />
          <TiltDial shape="boatSide" angle={v.imu.pitch} rot={-v.imu.pitch} limit={15} label="TRIM" />
        </div>
      </div>
      <div className="flight mono">
        <div><span className="label">SOG</span><b>{(v.spd / 1.852).toFixed(1)}</b><i>kn</i></div>
        <div><span className="label">COG</span><b>{hdg3(v.hdg)}</b><i>° {cardinal(v.hdg)}</i></div>
        <div><span className="label">DEPTH</span><b>{depth.toFixed(1)}</b><i>m (sounder)</i></div>
        <div><span className="label">ENERGY</span><b className={e}>{Math.round(v.energy * 100)}</b><i>%</i></div>
        <div><span className="label">DRIVE</span><b>{v.power.current.toFixed(0)}</b><i>A</i></div>
        <div><span className="label">SEA STATE</span><b>1</b><i>calm · river</i></div>
      </div>
    </>
  );
}

const sign = (x: number, d = 1) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}`;

function feedLine(v: VehicleState, s: { t: number; energy: number; spd: number; link: number; pos: [number, number] }, start?: string) {
  const time = start ? zuluHms(simDate(start, s.t)) : s.t.toFixed(0);
  return `${time} ${mgrs(s.pos).replace(/ /g, "")} SPD${String(Math.round(s.spd)).padStart(3, "0")} E${(s.energy * 100).toFixed(1).padStart(5, "0")} L${Math.round(s.link * 100).toString().padStart(3, "0")}`;
}

/** Small card that follows the cursor when hovering a vehicle on the map. */
export function HoverCard() {
  const hover = useStore((s) => s.hover);
  const v = useStore((s) => (s.hover ? s.vehicles.find((x) => x.id === s.hover!.id) : undefined));
  if (!hover || !v) return null;
  const e = level(v.energy, 0.3, 0.2);
  const l = level(v.link, 0.4, 0.2);
  return (
    <div className="hovercard" style={{ left: hover.x + 18, top: hover.y + 12 }}>
      <div className="hc-top">
        <span className="callsign">{v.id}</span>
        <span className="muted">{TYPE_LABEL[v.type]}</span>
      </div>
      <div className="muted">{v.order}</div>
      <div className="hc-grid mono">
        <span>E <b className={e}>{Math.round(v.energy * 100)}%</b></span>
        <span>SPD <b>{v.spd.toFixed(0)}</b></span>
        <span>HDG <b>{hdg3(v.hdg)}</b></span>
        <span>LNK <b className={l}>{Math.round(v.link * 100)}</b></span>
      </div>
      <div className="mono muted small">{mgrs(v.pos)}</div>
    </div>
  );
}

/** One row of status tags: how fresh the data is, health, whether we can command it, and its task. */
function StatusTags({ v }: { v: VehicleState }) {
  const t = useStore((s) => s.t);
  const health = !v.contact ? ["UNKNOWN", "s-unk"] : v.faults.length ? ["FAULT", "s-bad"] : ["OK", "s-ok"];
  return (
    <div className="status-tags mono">
      <span className={`stag ${v.contact ? "s-ok" : "s-unk"}`} title={v.contact ? "Telemetry is being received" : "Showing the last known state"}>
        DATA <b>{v.contact ? "LIVE" : `LKP ${ago(Math.max(0, t - v.lastContact))}`}</b>
      </span>
      <span className={`stag ${health[1]}`} title={v.faults.length ? `Reported: ${v.faults.join(", ")}` : undefined}>HEALTH <b>{health[0]}</b></span>
      <span className={`stag ${v.contact ? "s-ok" : "s-bad"}`}>CMD LINK <b>{v.contact ? "OK" : "NONE"}</b></span>
    </div>
  );
}
