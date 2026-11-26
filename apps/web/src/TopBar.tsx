import { useState } from "react";
import { useStore } from "./store";
import { send } from "./ws";
import { dtg, localHms, simDate, zuluHms } from "./time";
import { readiness } from "./military";

const SPEEDS = [0, 1, 10, 30, 60];

const TEAM = ["Cemre Dekeli", "Vincenzo Junior Di Rosa", "Francesco Balassone"];

/** Team badge; click to see the members. */
function Team() {
  const [open, setOpen] = useState(false);
  return (
    <div className="team">
      <button className={`team-btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)}>
        <span className="team-mark">AC</span>
        AeroCyber Defense Team
      </button>
      {open && (
        <div className="team-card">
          <div className="team-title">AeroCyber Defense Team</div>
          <ul>
            {TEAM.map((n) => <li key={n}>{n}</li>)}
          </ul>
          <div className="muted team-foot">EDTH Berlin hackathon</div>
        </div>
      )}
    </div>
  );
}

export function TopBar() {
  const scenario = useStore((s) => s.scenario);
  const t = useStore((s) => s.t);
  const speed = useStore((s) => s.speed);
  const connected = useStore((s) => s.connected);
  const d = scenario ? simDate(scenario.start, t) : null;
  const vehicles = useStore((s) => s.vehicles);
  const nextT = useStore((s) => s.plan?.nextScriptT);
  const tasks = useStore((s) => s.plan?.tasks);
  const r = { FMC: 0, PMC: 0, NMC: 0, UNKNOWN: 0 };
  for (const v of vehicles) r[readiness(v)]++;
  const linked = vehicles.filter((v) => v.contact).length;
  const logpacs = tasks?.filter((task) => task.type === "deliver") ?? [];
  const delivered = logpacs.filter((task) => task.status === "done").length;
  return (
    <header className="topbar">
      <div className="brand">
        <div className="brand-mark">
          <span className="logo" aria-label="SHEPHERD">
            {"SHEPHERD".split("").map((c, i) => (
              <span key={i}>{c}<i>.</i></span>
            ))}
          </span>
          <span className="acronym">Supervised Human-Enabled Planning for Heterogeneous Expeditionary Robotic Deployments</span>
        </div>
        <Team />
      </div>
      <div className="sitrep mono" title="Equipment readiness · units in contact · resupply delivered">
        <span className="lbl">SITREP</span>
        <span className="fmc">FMC {r.FMC}</span>
        <span className="pmc">PMC {r.PMC}</span>
        <span className="nmc">NMC {r.NMC}</span>
        {r.UNKNOWN > 0 && <span className="muted">UNKNOWN {r.UNKNOWN}</span>}
        <span className="div" />
        <span>COMMS {linked}/{vehicles.length}</span>
        <span>LOGPAC {delivered}/{logpacs.length}</span>
      </div>
      {d && (
        <div className="clock mono">
          <span className="big">{localHms(d)}</span>
          <span className="muted">LOCAL</span>
          <span>{zuluHms(d)}</span>
          <span className="accent">{dtg(d)}</span>
        </div>
      )}
      <div className="controls">
        {SPEEDS.map((s) => (
          <button key={s} className={`chip ${s === speed ? "on" : ""}`} onClick={() => send({ type: "setSpeed", speed: s })}>
            {s === 0 ? "❚❚" : `${s}×`}
          </button>
        ))}
        <button className="chip" onClick={() => send({ type: "reset" })} title="Restart scenario">↺</button>
        {nextT !== null && nextT !== undefined && (
          <button className="chip next" onClick={() => send({ type: "seek", t: Math.max(t, nextT - 20) })} title="Jump to 20 s before the next scripted event">
            ⏭ {scenario ? zuluHms(simDate(scenario.start, nextT)).slice(0, 5) : ""}
          </button>
        )}
        <button className="chip" onClick={() => document.documentElement.classList.toggle("redlight")} title="Red-light night mode (N)">☾</button>
        <span className={`status-dot ${connected ? "ok" : "crit"}`} title={connected ? "Server connected" : "Disconnected"} />
      </div>
    </header>
  );
}
