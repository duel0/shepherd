// Event log strip under the map: battery, failsafe, link and arrival events, newest first.
import { useStore } from "./store";
import { simDate, zuluHms } from "./time";

const ICON = { info: "●", warn: "▲", crit: "◆" } as const;

export function EventLog() {
  const events = useStore((s) => s.events);
  const start = useStore((s) => s.scenario?.start);
  const t = useStore((s) => s.t);
  const select = useStore((s) => s.select);
  const crit = events.filter((e) => e.severity === "crit").length;
  return (
    <section className="eventlog">
      <header className="mono">
        <span>EVENT LOG</span>
        <span className="muted">{events.length} events · {crit} critical</span>
      </header>
      <div className="eventlog-rows">
        {events.length === 0 && <div className="muted mono empty">No events yet.</div>}
        {[...events].reverse().map((e) => (
          <button key={e.id} className={`ev ${e.severity} ${t - e.t < 20 ? "fresh" : ""}`} onClick={() => select(e.vehicle)}>
            <span className="ev-icon">{ICON[e.severity]}</span>
            <span className="mono muted">{start ? zuluHms(simDate(start, e.t)) : e.t}</span>
            <span className="mono ev-veh">{e.vehicle}</span>
            <span>{e.text}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
