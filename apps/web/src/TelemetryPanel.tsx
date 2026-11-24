import type { VehicleState } from "@shepherd/shared";
import { history, useStore } from "./store";
import { cardinal, duration, hdg3, km, latLon, level, mgrs, TYPE_LABEL } from "./format";
import { Bars, Compass, Ring, Sparkline } from "./widgets";
import { zuluHms, simDate } from "./time";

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
  const air = v.type !== "ugv.tracked";

  return (
    <aside className="panel telemetry">
      <header className="tele-head">
        <div>
          <div className="tele-callsign">{v.id}</div>
          <div className="muted">{TYPE_LABEL[v.type]}</div>
        </div>
        <span className={`pill ${v.status}`}>{v.status.toUpperCase()}</span>
        <button className="close" onClick={() => select(null)} title="Close">✕</button>
      </header>

      <div className="tele-order">
        <span className="label">ORDER</span>
        <span>{v.order}</span>
        {v.remainingM !== undefined && v.status === "moving" && (
          <span className="mono muted">{km(v.remainingM)} · ETA {duration(v.etaS ?? 0)}</span>
        )}
      </div>

      <div className="gauges">
        <figure>
          <Ring value={v.energy} color={COLOR[e]} label={`${Math.round(v.energy * 100)}%`} sub="ENERGY" />
        </figure>
        <figure>
          <Compass heading={v.hdg} />
          <figcaption className="mono">{hdg3(v.hdg)}° {cardinal(v.hdg)}</figcaption>
        </figure>
        <figure>
          <Ring value={v.spd / (air ? 80 : 25)} color="var(--info)" label={v.spd.toFixed(0)} sub="KM/H" />
        </figure>
      </div>

      <dl className="readouts">
        <dt>MGRS</dt><dd className="mono accent">{mgrs(v.pos)}</dd>
        <dt>WGS84</dt><dd className="mono">{latLon(v.pos)}</dd>
        <dt>ALT AGL</dt><dd className="mono">{v.alt} m</dd>
        <dt>LINK</dt>
        <dd className="mono">
          <Bars value={v.link} /> <span className={l}>{Math.round(v.link * 100)}%</span>
          <span className="muted"> via {v.linkVia ?? "— NO LINK"}</span>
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
