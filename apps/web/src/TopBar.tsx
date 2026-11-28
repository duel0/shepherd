import { useEffect, useRef, useState } from "react";
import { useStore } from "./store";
import { send } from "./ws";
import { dtg, localHms, simDate, zuluHms } from "./time";
import { readiness } from "./military";
import { SoundToggle } from "./SoundToggle";

const SPEEDS = [0, 1, 10, 30, 60];

const TEAM = ["Cemre Dekeli", "Vincenzo Junior Di Rosa", "Francesco Balassone"];

/** SHEPHERD mark: three stacked chevrons, one leader guiding a group, read as a rank insignia. */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 34 34" aria-hidden>
      <g fill="none" stroke="var(--accent)" strokeWidth="4" strokeLinejoin="miter" strokeLinecap="square">
        <path d="M5 13 17 5 29 13" />
        <path d="M5 22 17 14 29 22" opacity=".75" />
        <path d="M5 31 17 23 29 31" opacity=".5" />
      </g>
    </svg>
  );
}

/** Brand lockup in the EDTH style ("EDTH │ European / Defense / Tech Hub"); click for the team. */
function Brand() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="brand" ref={ref}>
      <button className={`lockup ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open}
        title="SHEPHERD · Supervised Human-Enabled Planning for Heterogeneous Expeditionary Robotic Deployments · click for the team">
        <Mark />
        <span className="wordmark">SHEPHERD</span>
        <span className="lockup-rule" />
        <span className="lockup-team">AeroCyber<br />Defense<br />Team</span>
      </button>
      {open && (
        <div className="team-card">
          <div className="team-title">AEROCYBER DEFENSE TEAM</div>
          <ul>
            {TEAM.map((n) => <li key={n}>{n}</li>)}
          </ul>
          <div className="team-acronym"><b>SHEPHERD</b> · Supervised Human-Enabled Planning for Heterogeneous Expeditionary Robotic Deployments</div>
          <div className="muted team-foot">EDTH Berlin hackathon</div>
        </div>
      )}
    </div>
  );
}

export function TopBar() {
  const canControlClock = useStore((s) => s.identity.mode !== "multi-demo" || s.identity.principal === "instructor");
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
      <Brand />
      <div className="sitrep mono" title="Equipment readiness · units in contact · resupply delivered">
        <span className="lbl">SITREP</span>
        <span className="fmc">FMC {r.FMC}</span>
        <span className="pmc">PMC {r.PMC}</span>
        <span className="nmc">NMC {r.NMC}</span>
        {r.UNKNOWN > 0 && <span className="muted">UNKNOWN {r.UNKNOWN}</span>}
        <span className="div extra" />
        <span className="extra">COMMS {linked}/{vehicles.length}</span>
        <span className="extra">LOGPAC {delivered}/{logpacs.length}</span>
      </div>
      {d && (
        <div className="clock mono">
          <span className="big">{localHms(d)}</span>
          <span className="muted zulu">LOCAL</span>
          <span className="zulu">{zuluHms(d)}</span>
          <span className="accent dtg">{dtg(d)}</span>
        </div>
      )}
      <div className="controls">
        <SoundToggle />
        {SPEEDS.map((s) => (
          <button key={s} disabled={!canControlClock} className={`chip ${s === speed ? "on" : ""}`} onClick={() => send({ type: "setSpeed", speed: s })}>
            {s === 0 ? "❚❚" : `${s}×`}
          </button>
        ))}
        <button className="chip" disabled={!canControlClock} onClick={() => send({ type: "reset" })} title="Restart from the beginning">↺</button>
        {nextT !== null && nextT !== undefined && (
          <button className="chip next" disabled={!canControlClock} onClick={() => send({ type: "seek", t: Math.max(t, nextT - 20) })} title="Skip to just before the next event">
            ⏭ {scenario ? zuluHms(simDate(scenario.start, nextT)).slice(0, 5) : ""}
          </button>
        )}
        <button className="chip" onClick={() => document.documentElement.classList.toggle("redlight")} title="Red-light night mode (N)">☾</button>
        <span className={`status-dot ${connected ? "ok" : "crit"}`} title={connected ? "Connected to server" : "No connection to server"} />
      </div>
    </header>
  );
}
