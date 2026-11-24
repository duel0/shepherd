import { useStore } from "./store";
import { send } from "./ws";
import { dtg, localHms, simDate, zuluHms } from "./time";

const SPEEDS = [0, 1, 10, 30, 60];

export function TopBar() {
  const scenario = useStore((s) => s.scenario);
  const t = useStore((s) => s.t);
  const speed = useStore((s) => s.speed);
  const connected = useStore((s) => s.connected);
  const d = scenario ? simDate(scenario.start, t) : null;
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">SHEPHERD</span>
        <span className="muted">{scenario?.name ?? "connecting…"}</span>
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
        <span className={`status-dot ${connected ? "ok" : "crit"}`} title={connected ? "Server connected" : "Disconnected"} />
      </div>
    </header>
  );
}
