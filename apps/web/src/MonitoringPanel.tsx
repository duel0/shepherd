import { useState } from "react";
import { useStore } from "./store";
import { send } from "./ws";
import { TaskBoard } from "./PlanPanel";
import { ago } from "./time";

export function MissionsPanel() {
  const plan = useStore((s) => s.plan);
  const tasks = plan?.tasks ?? [];
  const t = useStore((s) => s.t);
  return <aside className="panel plan"><h2>Missions</h2><p className="muted">Assignments, completion criteria and observed results.</p><TaskBoard tasks={tasks} t={t} /></aside>;
}

export function MonitoringPanel() {
  const monitor = useStore((s) => s.monitor);
  const plan = useStore((s) => s.plan);
  const t = useStore((s) => s.t);
  const select = useStore((s) => s.select);
  const [resolved, setResolved] = useState(false);
  const anomalies = monitor?.anomalies ?? [];
  const active = anomalies.filter((a) => a.state !== "resolved");
  const executions = plan?.proposals.flatMap((p) => p.changes.filter((c) => c.execution)) ?? [];
  return (
    <aside className="panel plan monitoring">
      <h2>Monitoring</h2>
      <div className="monitor-summary"><b>{active.length} active anomalies</b><span className="muted">Independent of decision review</span></div>
      <section className="monitor-card">
        <b>Decision engine: {monitor?.planner.state ?? "waiting"}</b>
        <p className="muted">{monitor?.planner.detail ?? "Monitoring continues while the engine computes proposals."}</p>
        {monitor?.planner.state === "error" && <button className="btn" onClick={() => send({ type: "retry-planner" })}>Restart decision engine</button>}
      </section>
      {!active.length && <p className="muted">No active anomalies in the received data.</p>}
      {(resolved ? anomalies : active).map((a) => (
        <section className={`monitor-card ${a.severity}`} key={a.id}>
          <button className="link-btn" onClick={() => select(a.vehicle)}>{a.vehicle}</button>
          <span className="mono muted"> {a.state.toUpperCase()}</span>
          <p>{a.text}</p>
          <div className="muted">Opened {ago(t - a.openedT)} ago · last assessment {ago(t - a.updatedT)} ago</div>
          {a.state === "open" && <button className="btn" onClick={() => send({ type: "acknowledge-anomaly", id: a.id })}>Acknowledge</button>}
        </section>
      ))}
      <button className="link-btn" onClick={() => setResolved(!resolved)}>{resolved ? "Hide resolved anomalies" : "Show resolved anomalies"}</button>
      <h3>Command receipts</h3>
      {executions.length === 0 && <p className="muted">No approved commands yet.</p>}
      {executions.slice(-20).reverse().map((c) => <section className="monitor-card" key={c.id}><b>{c.vehicle} · {c.execution!.state.toUpperCase()}</b><p>{c.title}</p><div className="muted">{c.execution!.detail ?? c.progress?.text}</div></section>)}
    </aside>
  );
}
