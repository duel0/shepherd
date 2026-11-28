// INJECTOR ENGINE: the exercise-control ("red cell") console. It sees ground truth, owns the
// exercise clock, and injects faults, jamming, new tasks and the scenario's scripted events,
// while the operator works on SHEPHERD (port 5173) with only what their radios tell them.
import { useMemo, useState } from "react";
import type { Injection, LonLat, Site } from "@shepherd/shared";
import { useStore } from "../store";
import { send } from "../ws";
import { localHms, simDate, zuluHms } from "../time";
import { InjectorMap, trueState, type Tool } from "./InjectorMap";
import { connectionState } from "../connection";
import { ScenarioSelect } from "./ScenarioSelect";
import { ScenarioBuilder } from "./ScenarioBuilder";
import { byException, OPEN_MAX } from "../fleetGroups";
import { EnvironmentPane, compass, type RoadDraft, type WeatherDraft } from "./EnvironmentPane";

const SPEEDS = [0, 1, 10, 30, 60];
const CARGO = ["medical", "ammo", "water", "batteries", "fuel"];
const TYPE: Record<string, string> = { "ugv.tracked": "UGV", "uav.vtol": "UAV", "uav.multirotor": "UAV", "usv.surface": "USV" };
const FAULTS: { kind: "motor" | "sensor" | "radio" | "gnss" | "destroyed" | "repair"; label: string; hint: string }[] = [
  { kind: "motor", label: "DRIVE FAIL", hint: "Stops; aircraft lands" },
  { kind: "sensor", label: "SENSOR FAIL", hint: "Camera / EO-IR offline" },
  { kind: "radio", label: "RADIO FAIL", hint: "Goes silent" },
  { kind: "gnss", label: "GNSS FAIL", hint: "No position fix" },
  { kind: "destroyed", label: "DESTROY", hint: "Vehicle lost" },
  { kind: "repair", label: "REPAIR", hint: "Clear all faults" },
];

type LogEntry = { t: number; text: string };

function Mark() {
  return (
    <svg width="30" height="30" viewBox="0 0 34 34" aria-hidden>
      <g fill="none" stroke="var(--red)" strokeWidth="4" strokeLinecap="square">
        <path d="M5 13 17 5 29 13" /><path d="M5 22 17 14 29 22" opacity=".75" /><path d="M5 31 17 23 29 31" opacity=".5" />
      </g>
    </svg>
  );
}

const pick = <T,>(xs: T[], n: number): T[] => [...xs].sort(() => Math.random() - 0.5).slice(0, n);

export function Injector() {
  const scenario = useStore((s) => s.scenario);
  const t = useStore((s) => s.t);
  const speed = useStore((s) => s.speed);
  const vehicles = useStore((s) => s.vehicles);
  const truth = useStore((s) => s.truth);
  const sites = useStore((s) => s.sites);
  const plan = useStore((s) => s.plan);
  const connected = useStore((s) => s.connected);
  const lastTickAt = useStore((s) => s.lastTickAt);
  const [tool, setTool] = useState<Tool>("select");
  const [radiusKm, setRadiusKm] = useState(6);
  const [effects, setEffects] = useState<("gnss" | "radio")[]>(["gnss", "radio"]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"script" | "task" | "env" | "presets" | "builder">("script");
  const [wx, setWx] = useState<WeatherDraft>({ windKmh: 45, windFromDeg: 270, rain: 2, fog: false, temperatureC: 2 });
  const [road, setRoad] = useState<RoadDraft>({ condition: "blocked", radiusM: 200 });
  const [areaKm, setAreaKm] = useState(8);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [req, setReq] = useState({ to: "", priority: 1, kind: "medical", kg: 120 });
  const [log, setLog] = useState<LogEntry[]>([]);
  const [battery, setBattery] = useState(15);
  const live = connectionState(connected, lastTickAt, performance.now()) === "live";
  const clock = (st: number) => (scenario ? localHms(simDate(scenario.start, st)).slice(0, 5) : "--:--");

  const note = (text: string) => setLog((l) => [{ t: useStore.getState().t, text }, ...l].slice(0, 80));
  const inject = (injection: Injection, text: string) => { send({ type: "inject", injection }); note(text); };

  const real = useMemo(() => vehicles.map((v) => trueState(v, truth)), [vehicles, truth]);
  const sel = real.find((v) => v.id === selected);
  const selTruth = truth.find((v) => v.id === selected);
  const opView = vehicles.find((v) => v.id === selected);
  const pending = plan?.proposals.reduce((n, p) => n + p.issues.filter((i) => i.changeIds.some((id) => p.changes.find((c) => c.id === id)?.status === "pending")).length, 0) ?? 0;
  const activeZones = plan?.zones.filter((z) => z.active) ?? [];
  const units = sites.filter((s) => s.kind !== "forward_support_point");
  const script = useStore((s) => s.script);
  const next = script.filter((x) => !x.fired).sort((a, b) => a.t - b.t)[0];

  const placeJam = (at: LonLat) => {
    inject({ kind: "jamming", center: at, radiusM: radiusKm * 1000, effects, name: `EW cell ${String.fromCharCode(65 + (log.length % 26))}` }, `Jamming ${radiusKm} km (${effects.join(" + ").toUpperCase()})`);
    setTool("select");
  };
  const place = (at: LonLat) => {
    if (tool === "jam") return placeJam(at);
    if (tool === "weather") {
      const name = `Weather cell ${String.fromCharCode(65 + (log.length % 26))}`;
      inject({ kind: "weather", name, center: at, radiusM: areaKm * 1000, ...wx }, `${name} (${areaKm} km): ${wx.windKmh} km/h from ${compass(wx.windFromDeg)}${wx.rain ? wx.rain === 2 ? ", heavy rain" : ", light rain" : ""}${wx.fog ? ", fog" : ""}`);
    }
    if (tool === "road") {
      const name = road.condition === "blocked" ? "crater" : "damaged road";
      inject({ kind: "road-condition", center: at, radiusM: road.radiusM, condition: road.condition, name }, `Road ${road.condition === "blocked" ? "blocked (crater)" : "damaged"}, ${road.radiusM} m`);
    }
    setTool("select");
  };
  const previewKm = tool === "weather" ? areaKm : tool === "road" ? road.radiusM / 1000 : radiusKm;
  const pickSite = (s: Site) => { setReq((r) => ({ ...r, to: s.id })); setTab("task"); setTool("select"); };

  const presets: { name: string; desc: string; run: () => void }[] = [
    { name: "Swarm battery failure", desc: "Three ground robots on the move lose battery cells at once.", run: () => {
      const ugvs = pick(real.filter((v) => v.type === "ugv.tracked" && v.status === "moving"), 3);
      for (const v of ugvs) inject({ kind: "battery", vehicle: v.id, energy: 0.14 + Math.random() * 0.08 }, `${v.id} battery cell failure`);
      if (!ugvs.length) note("Swarm battery failure: no ground robot is moving");
    } },
    { name: "Front-wide blackout", desc: "A 15 km radio + GNSS jamming zone along the border.", run: () =>
      inject({ kind: "jamming", center: [25.36, 54.25], radiusM: 15000, effects: ["radio", "gnss"], name: "EW front-wide blackout" }, "Front-wide blackout (15 km)") },
    { name: "Mass casualty", desc: "Three P1 medical requests from three different units.", run: () => {
      for (const s of pick(units, 3)) inject({ kind: "request", to: s.id, priority: 1, cargo: { kind: "medical", kg: 80 + Math.round(Math.random() * 80) }, label: "medical" }, `P1 medical → ${s.name}`);
    } },
    { name: "Downed crew search", desc: "A P1 search: sweep a 3 km-wide area for a downed crew.", run: () =>
      inject({ kind: "search-request", center: [25.24 + Math.random() * 0.12, 54.33 + Math.random() * 0.08], radiusM: 1500, priority: 1, label: "Search for a downed crew" }, "P1 search: downed crew") },
    { name: "Lose the relays", desc: "Both relay drones' radios fail.", run: () => {
      for (const v of real.filter((x) => x.id.startsWith("RELAY"))) inject({ kind: "radio", vehicle: v.id }, `${v.id} radio failure`);
    } },
    { name: "Drone down", desc: "A scouting drone in flight suffers a motor failure.", run: () => {
      const d = pick(real.filter((v) => v.type.startsWith("uav") && v.status !== "landed" && v.id.startsWith("HAWK")), 1)[0];
      if (d) inject({ kind: "motor", vehicle: d.id }, `${d.id} motor failure`); else note("Drone down: no drone in flight");
    } },
    { name: "All clear", desc: "Stop every jamming zone and repair every robot.", run: () => {
      for (const z of activeZones) inject({ kind: "stop-jamming", zone: z.id }, `Stop jamming: ${z.name}`);
      for (const v of truth.filter((x) => x.faults.length && !x.destroyed)) inject({ kind: "repair", vehicle: v.id }, `${v.id} repaired`);
    } },
  ];

  const reaction = useStore((s) => s.events).filter((e) => e.vehicle === "SHEPHERD" || e.vehicle === "OPERATOR").slice(-30).reverse();

  return (
    <div className="ij">
      <header className="ij-top">
        <div className="ij-brand"><Mark /><span className="ij-word">INJECTOR ENGINE</span><span className="ij-rule" /><span className="ij-sub">Exercise<br />Control<br />Cell</span></div>
        <div className="ij-clock mono"><span className="big">{scenario ? localHms(simDate(scenario.start, t)) : "--:--:--"}</span><span className="muted">LOCAL</span><span>{scenario ? zuluHms(simDate(scenario.start, t)) : ""}</span></div>
        <ScenarioSelect />
        <div className="ij-speed mono">
          {SPEEDS.map((s) => <button key={s} className={`chip ${s === speed ? "on" : ""}`} onClick={() => send({ type: "setSpeed", speed: s })}>{s === 0 ? "❚❚" : `${s}×`}</button>)}
          <button className="chip" title="Restart the exercise" onClick={() => { if (confirm("Restart the whole exercise for everyone?")) { send({ type: "reset" }); setLog([]); } }}>↺</button>
        </div>
        <div className="ij-op mono">
          <span>OPERATOR</span>
          <b className={pending ? "warn" : ""}>{pending ? `${pending} decision${pending > 1 ? "s" : ""} waiting` : "no decisions waiting"}</b>
          <span className="muted">· {(plan?.authority ?? "ask-all").replace("ask-all", "ASK ALL").replace("routine", "ROUTINE AUTO").replace("auto", "AUTO + REPORT")}</span>
          <span className={`status-dot ${live ? "ok" : "crit"}`} title={live ? "Connected" : "No data"} />
        </div>
      </header>

      <div className="ij-main">
        <aside className="ij-fleet">
          <div className="ij-h">FLEET · GROUND TRUTH</div>
          {(() => {
            const fleetRow = (v: (typeof real)[number]) => {
              const tv = truth.find((x) => x.id === v.id);
            const op = vehicles.find((x) => x.id === v.id)!;
            return (
              <button key={v.id} className={`ij-row ${v.id === selected ? "on" : ""}`} onClick={() => setSelected(v.id === selected ? null : v.id)}>
                <span className="ij-id mono">{v.id}<i>{TYPE[v.type]}</i></span>
                <span className="ij-bar"><i style={{ width: `${Math.round(v.energy * 100)}%`, background: v.energy < 0.2 ? "var(--crit)" : v.energy < 0.4 ? "var(--warn)" : "var(--ok)" }} /></span>
                <span className="ij-pct mono">{Math.round(v.energy * 100)}%</span>
                <span className="ij-flags mono">
                  {tv?.destroyed ? <em className="dead">DESTROYED</em> : tv?.depleted ? <em className="dead">OFF</em> : null}
                  {!op.contact && !tv?.destroyed && <em className="blind">OPERATOR BLIND</em>}
                  {(tv?.faults ?? []).map((f) => <em key={f} className="fault">{f.toUpperCase()}</em>)}
                </span>
              </button>
            );
            };
            // by exception: destroyed / out of power / faults / operator blind / low battery first, then by type
            const { flagged, groups } = byException(real, (v) => {
              const tv = truth.find((x) => x.id === v.id), op = vehicles.find((x) => x.id === v.id);
              if (tv?.destroyed) return { rank: 0, why: "destroyed" };
              if (tv?.depleted) return { rank: 1, why: "off" };
              if (tv?.faults.length) return { rank: 2, why: "fault" };
              if (op && !op.contact) return { rank: 3, why: "operator blind" };
              if (v.energy < 0.3) return { rank: 4, why: "battery low" };
              return null;
            });
            return (
              <>
                <div className="ij-h">AFFECTED <b>{flagged.length}</b></div>
                {flagged.map(({ v }) => fleetRow(v))}
                {groups.map((g) => {
                  const isOpen = openGroups[g.key] ?? (g.rest.length <= OPEN_MAX || g.rest.some((v) => v.id === selected));
                  return (
                    <div key={g.key}>
                      <button className="ij-group mono" onClick={() => setOpenGroups({ ...openGroups, [g.key]: !isOpen })} aria-expanded={isOpen}>
                        {isOpen ? "▾" : "▸"} {g.title.toUpperCase()} <b>{g.rest.length}</b>
                      </button>
                      {isOpen && g.rest.map(fleetRow)}
                    </div>
                  );
                })}
              </>
            );
          })()}
        </aside>

        <section className="ij-center">
          <InjectorMap tool={tool} radiusKm={previewKm} selected={selected} onSelect={setSelected} onPlace={place} onSite={pickSite} />
          <div className="ij-tools mono">
            <button className={tool === "select" ? "on" : ""} onClick={() => setTool("select")} title="Select a robot">◎ SELECT</button>
            <button className={tool === "jam" ? "on" : ""} onClick={() => setTool("jam")} title="Click the map to place jamming">≋ JAM</button>
            <button className={tool === "request" ? "on" : ""} onClick={() => setTool("request")} title="Click a unit to send it a new task">✚ REQUEST</button>
            {tool === "jam" && (
              <div className="ij-jam">
                <label>RADIUS <input type="range" min={2} max={20} value={radiusKm} onChange={(e) => setRadiusKm(Number(e.target.value))} /> <b>{radiusKm} km</b></label>
                {(["radio", "gnss"] as const).map((x) => (
                  <label key={x}><input type="checkbox" checked={effects.includes(x)} onChange={() => setEffects((f) => f.includes(x) ? f.filter((y) => y !== x) : [...f, x])} disabled={effects.length === 1 && effects.includes(x)} /> {x.toUpperCase()}</label>
                ))}
                <span className="muted">click the map</span>
              </div>
            )}
            <button className={tool === "weather" || tool === "road" ? "on" : ""} onClick={() => { setTab("env"); if (tool !== "weather" && tool !== "road") setTool("road"); }} title="Weather areas and road damage">◐ ENVIRONMENT</button>
            {tool === "request" && <div className="ij-jam"><span className="muted">click a unit on the map</span></div>}
            {tool === "weather" && <div className="ij-jam"><span className="muted">click the map to place a {areaKm} km weather area</span></div>}
            {tool === "road" && <div className="ij-jam"><span className="muted">click a road to mark it {road.condition === "blocked" ? "blocked" : "damaged"} ({road.radiusM} m)</span></div>}
          </div>
          {activeZones.length > 0 && (
            <div className="ij-zones mono">
              {activeZones.map((z) => <button key={z.id} onClick={() => inject({ kind: "stop-jamming", zone: z.id }, `Stop jamming: ${z.name}`)} title="Stop this jamming">≋ {z.name.split("·")[0].trim()} ✕</button>)}
            </div>
          )}
          <div className="ij-legend mono"><span><i className="sw truth" />TRUE POSITION</span><span><i className="sw ghost" />OPERATOR'S LAST KNOWN</span></div>
        </section>

        <aside className="ij-side">
          {sel && selTruth && (
            <section className="ij-target">
              <div className="ij-h">TARGET <b>{sel.id}</b> <button className="x" onClick={() => setSelected(null)}>✕</button></div>
              <div className="ij-truth mono">
                <span>TRUE {Math.round(sel.energy * 100)}% · {sel.status.toUpperCase()} · LINK {Math.round(selTruth.link * 100)}%</span>
                <span className="muted">OPERATOR SEES {opView?.contact ? `${Math.round((opView?.energy ?? 0) * 100)}% · LIVE` : "NOTHING (LOST CONTACT)"}</span>
              </div>
              <label className="ij-bat mono">BATTERY <input type="range" min={0} max={100} value={battery} onChange={(e) => setBattery(Number(e.target.value))} /> <b>{battery}%</b>
                <button className="btn inj" onClick={() => inject({ kind: "battery", vehicle: sel.id, energy: battery / 100 }, `${sel.id} battery → ${battery}%`)}>SET</button>
              </label>
              <div className="ij-faults">
                {FAULTS.map((f) => (
                  <button key={f.kind} className={`btn ${f.kind === "repair" ? "ok" : f.kind === "destroyed" ? "dead" : "inj"}`} title={f.hint}
                    disabled={selTruth.destroyed && f.kind !== "repair"}
                    onClick={() => inject({ kind: f.kind, vehicle: sel.id } as Injection, `${sel.id}: ${f.label.toLowerCase()}`)}>{f.label}</button>
                ))}
              </div>
            </section>
          )}

          <nav className="ij-tabs mono">
            <button className={tab === "script" ? "on" : ""} onClick={() => setTab("script")}>SCENARIO</button>
            <button className={tab === "task" ? "on" : ""} onClick={() => setTab("task")}>NEW TASK</button>
            <button className={tab === "env" ? "on" : ""} onClick={() => setTab("env")}>ENVIRONMENT</button>
            <button className={tab === "presets" ? "on" : ""} onClick={() => setTab("presets")}>PRESETS</button>
            <button className={tab === "builder" ? "on" : ""} onClick={() => setTab("builder")}>AI BUILDER</button>
          </nav>

          <div hidden={tab !== "builder"}><ScenarioBuilder /></div>

          {tab === "script" && (
            <section className="ij-pane">
              <div className="ij-next mono">{next ? <>NEXT INJECT <b>{clock(next.t)}</b> · in {Math.max(0, Math.round((next.t - t) / 60))} min</> : "ALL SCRIPTED INJECTS FIRED"}</div>
              {script.map((x) => (
                <div key={x.index} className={`ij-card ${x.fired ? "fired" : ""}`}>
                  <div className="ij-card-h mono"><b>{x.at}</b><span>{x.kind.replace("-", " ").toUpperCase()}</span>{x.fired ? <em>FIRED</em> : <em className="wait">in {Math.max(0, Math.round((x.t - t) / 60))} min</em>}</div>
                  <p>{x.label}</p>
                  {!x.fired && <button className="btn inj" onClick={() => { send({ type: "fire-script", index: x.index }); note(`Scripted inject fired early: ${x.label}`); }}>FIRE NOW</button>}
                </div>
              ))}
            </section>
          )}

          {tab === "task" && (
            <section className="ij-pane">
              <label className="ij-field"><span className="mono">DESTINATION</span>
                <select value={req.to} onChange={(e) => setReq({ ...req, to: e.target.value })}>
                  <option value="">Choose a unit (or ✚ REQUEST on the map)</option>
                  {units.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <div className="ij-field"><span className="mono">PRIORITY</span>
                <div className="ij-seg mono">{[1, 2, 3, 4].map((p) => <button key={p} className={req.priority === p ? `on p${p}` : ""} onClick={() => setReq({ ...req, priority: p })}>P{p}</button>)}</div>
                <small className="muted">{req.priority === 1 ? "Life-critical · needed within 60 min" : req.priority === 2 ? "Urgent · within 2 h" : "Routine · within 4 h"}</small>
              </div>
              <div className="ij-field"><span className="mono">CARGO</span>
                <div className="ij-chips">{CARGO.map((c) => <button key={c} className={`chip ${req.kind === c ? "on" : ""}`} onClick={() => setReq({ ...req, kind: c })}>{c}</button>)}</div>
              </div>
              <label className="ij-field"><span className="mono">WEIGHT</span>
                <span className="ij-kg"><input type="number" min={10} max={2000} step={10} value={req.kg} onChange={(e) => setReq({ ...req, kg: Number(e.target.value) })} /> kg</span>
              </label>
              <button className="btn inj big" disabled={!req.to}
                onClick={() => inject({ kind: "request", to: req.to, priority: req.priority, cargo: { kind: req.kind, kg: req.kg }, label: req.kind }, `P${req.priority} request: ${req.kg} kg ${req.kind} → ${sites.find((s) => s.id === req.to)?.name}`)}>
                ✚ INJECT REQUEST
              </button>
            </section>
          )}

          {tab === "env" && (
            <EnvironmentPane wx={wx} setWx={setWx} road={road} setRoad={setRoad} areaKm={areaKm} setAreaKm={setAreaKm}
              tool={tool} setTool={setTool} inject={inject} note={note} />
          )}

          {tab === "presets" && (
            <section className="ij-pane">
              {presets.map((p) => (
                <div key={p.name} className="ij-card">
                  <div className="ij-card-h"><b>{p.name}</b></div>
                  <p>{p.desc}</p>
                  <button className="btn inj" onClick={() => { note(`Preset: ${p.name}`); p.run(); }}>FIRE</button>
                </div>
              ))}
            </section>
          )}
        </aside>
      </div>

      <footer className="ij-logs">
        <section>
          <div className="ij-h">INJECT LOG</div>
          {log.length === 0 && <div className="muted">Nothing injected yet.</div>}
          {log.map((l, i) => <div key={i} className="ij-log mono"><b>{clock(l.t)}</b> {l.text}</div>)}
        </section>
        <section>
          <div className="ij-h">OPERATOR REACTION</div>
          {reaction.length === 0 && <div className="muted">No plans or decisions yet.</div>}
          {reaction.map((e) => <div key={e.id} className={`ij-log mono ${e.vehicle === "OPERATOR" ? "op" : ""}`}><b>{clock(e.t)}</b> <i>{e.vehicle}</i> {e.text}</div>)}
        </section>
      </footer>
    </div>
  );
}

