import { useState } from "react";
import { Scoreboard } from "./Scoreboard";
import { useStore } from "./store";
import { send } from "./ws";
import { TaskBoard } from "./PlanPanel";
import { ago } from "./time";
import { AfterActionPanel } from "./AfterActionPanel";

const PLANNER_STATE: Record<string, string> = { idle: "READY", busy: "WORKING", error: "ERROR", waiting: "WAITING" };

export function MissionsPanel() {
  const [review, setReview] = useState(false);
  const plan = useStore((s) => s.plan);
  const tasks = plan?.tasks ?? [];
  const t = useStore((s) => s.t);
  return <aside className="panel plan"><h2>Tasks</h2><Scoreboard /><TaskBoard tasks={tasks} t={t} /><button className="btn" aria-expanded={review} onClick={() => setReview(!review)}>{review ? "Close review" : "Review the night"}</button>{review && <AfterActionPanel />}</aside>;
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
      <div className="monitor-summary"><b>{active.length ? `${active.length} open alert${active.length === 1 ? "" : "s"}` : "All clear"}</b></div>
      <section className="monitor-card">
        <b>Planner: {PLANNER_STATE[monitor?.planner.state ?? "waiting"] ?? "WAITING"}</b>
        {monitor?.planner.detail && <p className="muted">{monitor.planner.detail}</p>}
        {monitor?.planner.state === "error" && <button className="btn" onClick={() => send({ type: "retry-planner" })}>Restart planner</button>}
      </section>
      {!active.length && <p className="muted">No open alerts.</p>}
      {(resolved ? anomalies : active).map((a) => (
        <section className={`monitor-card ${a.severity}`} key={a.id}>
          <button className="link-btn" onClick={() => select(a.vehicle)}>{a.vehicle}</button>
          {a.state !== "open" && a.state !== "acknowledged" && <span className="mono muted"> {a.state === "in-progress" ? "BEING HANDLED" : a.state.toUpperCase()}</span>}
          <p>{a.text}</p>
          <div className="muted">Opened {ago(t - a.openedT)} ago · updated {ago(t - a.updatedT)} ago</div>
        </section>
      ))}
      <button className="link-btn" onClick={() => setResolved(!resolved)}>{resolved ? "Hide resolved alerts" : "Show resolved alerts"}</button>
      <h3>Orders sent</h3>
      {executions.length === 0 && <p className="muted">No orders sent yet.</p>}
      {executions.slice(-20).reverse().map((c) => <section className="monitor-card" key={c.id}><b>{c.vehicle} · {c.execution!.state.toUpperCase()}</b><p>{c.title}</p><div className="muted">{c.execution!.detail ?? c.progress?.text}</div></section>)}
    </aside>
  );
}
