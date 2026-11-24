// Instructor console: inject faults on a vehicle or an area, or send a new request.
// Used as a tab next to PLAN and as a standalone page (?inject) for a judge's phone.
import { useState } from "react";
import type { Injection } from "@shepherd/shared";
import { useStore } from "./store";
import { send } from "./ws";

const VEHICLE_FAULTS: { kind: Exclude<Injection["kind"], "battery" | "jamming" | "stop-jamming" | "request">; label: string; hint: string }[] = [
  { kind: "motor", label: "Drive / motor failure", hint: "UGV stops; aircraft lands" },
  { kind: "sensor", label: "Sensor failure", hint: "camera / EO-IR offline" },
  { kind: "radio", label: "Radio failure", hint: "goes silent" },
  { kind: "gnss", label: "GNSS failure", hint: "no position fix" },
  { kind: "destroyed", label: "Destroyed", hint: "vehicle lost" },
  { kind: "repair", label: "Repair", hint: "clear all faults" },
];
const CARGO = ["medical", "ammo", "water", "batteries", "fuel"];

export function InjectPanel({ standalone = false }: { standalone?: boolean }) {
  const vehicles = useStore((s) => s.vehicles);
  const sites = useStore((s) => s.sites);
  const zones = useStore((s) => s.plan?.zones ?? []);
  const selectedId = useStore((s) => s.selectedId);
  const armed = useStore((s) => s.armed);
  const setArmed = useStore((s) => s.setArmed);
  const [target, setTarget] = useState<string>(selectedId ?? "ROVER-1");
  const [battery, setBattery] = useState(15);
  const [radius, setRadius] = useState(5);
  const [effects, setEffects] = useState<("gnss" | "radio")[]>(["gnss", "radio"]);
  const [site, setSite] = useState("COY1");
  const [req, setReq] = useState({ to: "COY1", priority: 1, kind: "medical", kg: 120 });
  const [flash, setFlash] = useState<string | null>(null);
  const v = vehicles.find((x) => x.id === target);

  const inject = (injection: Injection, msg: string) => {
    send({ type: "inject", injection });
    setFlash(msg);
    setTimeout(() => setFlash(null), 2500);
  };
  const jam = (center: [number, number], name: string) =>
    inject({ kind: "jamming", center, radiusM: radius * 1000, effects, name }, `Jamming active near ${name}`);
  const toggleEffect = (e: "gnss" | "radio") => setEffects((cur) => (cur.includes(e) ? cur.filter((x) => x !== e) : [...cur, e]));

  return (
    <aside className={`panel inject ${standalone ? "standalone" : ""}`}>
      <div className="inj-head">
        <span className="label">INSTRUCTOR · FAULT INJECTION</span>
        {flash && <span className="inj-flash mono">⚡ {flash}</span>}
      </div>

      <section className="inj-box">
        <div className="inj-title">Vehicle</div>
        <select value={target} onChange={(e) => setTarget(e.target.value)}>
          {vehicles.map((x) => (
            <option key={x.id} value={x.id}>{x.id} · {x.contact ? x.status : "no contact"}{x.faults.length ? ` · faults: ${x.faults.join(", ")}` : ""}</option>
          ))}
        </select>
        <div className="inj-row">
          <span>Battery failure → </span>
          <input type="range" min={0} max={60} value={battery} onChange={(e) => setBattery(Number(e.target.value))} />
          <b className="mono">{battery}%</b>
          <button className="btn danger" onClick={() => inject({ kind: "battery", vehicle: target, energy: battery / 100 }, `${target} battery ${battery}%`)}>INJECT</button>
        </div>
        <div className="inj-grid">
          {VEHICLE_FAULTS.map((f) => (
            <button key={f.kind} className={`inj-btn ${f.kind === "repair" ? "repair" : ""}`} onClick={() => inject({ kind: f.kind, vehicle: target }, `${target}: ${f.label.toLowerCase()}`)}>
              <b>{f.label}</b>
              <small>{f.hint}</small>
            </button>
          ))}
        </div>
        {v && v.faults.length > 0 && <div className="muted small">Active faults on {v.id}: {v.faults.join(", ")}</div>}
      </section>

      <section className="inj-box">
        <div className="inj-title">Area · jamming</div>
        <div className="inj-row">
          <label><input type="checkbox" checked={effects.includes("gnss")} onChange={() => toggleEffect("gnss")} /> GNSS</label>
          <label><input type="checkbox" checked={effects.includes("radio")} onChange={() => toggleEffect("radio")} /> Radio</label>
          <span className="muted">radius</span>
          <input type="range" min={2} max={12} value={radius} onChange={(e) => setRadius(Number(e.target.value))} />
          <b className="mono">{radius} km</b>
        </div>
        <div className="inj-row">
          {!standalone && (
            <button className={`btn ${armed ? "approve" : ""}`} disabled={!effects.length} onClick={() => setArmed(armed ? null : { radiusM: radius * 1000, effects })}>
              {armed ? "CLICK ON THE MAP…" : "⌖ PLACE ON MAP"}
            </button>
          )}
          <span className="muted">or at</span>
          <select value={site} onChange={(e) => setSite(e.target.value)}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button className="btn danger" disabled={!effects.length} onClick={() => { const s = sites.find((x) => x.id === site)!; jam(s.pos, s.name); }}>JAM</button>
        </div>
        {zones.filter((z) => z.active).map((z) => (
          <div key={z.id} className="inj-zone">
            <span className="mono crit">● {z.id}</span>
            <span>{z.name} · {(z.radiusM / 1000).toFixed(1)} km · {z.effects.join("+").toUpperCase()}</span>
            <button className="btn small" onClick={() => inject({ kind: "stop-jamming", zone: z.id }, `${z.id} stopped`)}>STOP</button>
          </div>
        ))}
      </section>

      <section className="inj-box">
        <div className="inj-title">New request</div>
        <div className="inj-row">
          <select value={req.to} onChange={(e) => setReq({ ...req, to: e.target.value })}>
            {sites.filter((s) => s.kind !== "forward_support_point").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={req.priority} onChange={(e) => setReq({ ...req, priority: Number(e.target.value) })}>
            {[1, 2, 3, 4].map((p) => <option key={p} value={p}>P{p}</option>)}
          </select>
          <select value={req.kind} onChange={(e) => setReq({ ...req, kind: e.target.value })}>
            {CARGO.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input type="number" min={10} max={800} step={10} value={req.kg} onChange={(e) => setReq({ ...req, kg: Number(e.target.value) })} />
          <span className="muted">kg</span>
        </div>
        <button className="btn danger" onClick={() => inject({ kind: "request", to: req.to, priority: req.priority, cargo: { kind: req.kind, kg: req.kg }, label: req.kind }, `P${req.priority} request sent`)}>
          SEND REQUEST
        </button>
      </section>
      <div className="muted small">Every injection reaches SHEPHERD like a real report: it re-plans and asks the operator in the PLAN tab.</div>
    </aside>
  );
}
