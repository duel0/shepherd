import { useEffect, useState } from "react";
import { useStore } from "./store";
import { send } from "./ws";
import { connectionState } from "./connection";
import { controllable } from "./coordination";

export function GroupControls({ context, close }: { context: { x: number; y: number } | null; close: () => void }) {
  const ids = useStore((s) => s.selectedIds);
  const vehicles = useStore((s) => s.vehicles);
  const plan = useStore((s) => s.plan);
  const session = useStore((s) => s.session);
  const result = useStore((s) => s.groupResult);
  const requestId = useStore((s) => s.groupRequestId);
  const connected = useStore((s) => s.connected);
  const lastTick = useStore((s) => s.lastTickAt);
  const [pending, setPending] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [tasks, setTasks] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const available = plan?.tasks.filter((t) => t.type === "deliver" && t.status === "pending" && !t.assignee) ?? [];
  const live = connectionState(connected, lastTick, performance.now()) === "live";
  const actor = useStore((s) => s.identity.principal);
  const authorized = ids.every((id) => controllable(plan?.coordination, actor, id));
  useEffect(() => { setPending(false); setAssigning(false); setTasks([]); setMessage(""); close(); }, [session]);
  useEffect(() => {
    if (result?.requestId === requestId) { setPending(false); setMessage(""); }
  }, [result, requestId]);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => { setPending(false); setMessage("No receipt yet. Check the orders before sending again."); }, 12_000);
    return () => clearTimeout(timer);
  }, [pending]);
  const command = (action: "rtb" | "assign") => {
    const requestId = crypto.randomUUID();
    useStore.setState({ groupRequestId: requestId, groupResult: null });
    const sent = send({ type: "group-command", requestId, vehicles: [...ids], action, ...(action === "assign" ? { tasks } : {}) });
    setPending(sent); setMessage(sent ? "Orders sent. Waiting for receipts…" : "Connection unavailable. No orders sent.");
    if (sent) { setAssigning(false); setTasks([]); close(); }
  };
  const menu = <>
    <button className="btn approve" disabled={!live || pending || !ids.length || !authorized} title="Return interrupts current tasks" onClick={() => command("rtb")}>Return to base</button>
    <button className="btn" disabled={pending || !ids.length || !available.length || !authorized} onClick={() => { setAssigning(true); close(); }}>Assign tasks</button>
  </>;
  return <div className="group-controls" onContextMenu={(e) => e.stopPropagation()}>
    <div className="group-toolbar">
      <button className="btn" onClick={() => useStore.getState().selectMany(vehicles.filter((v) => v.type === "ugv.tracked" && controllable(plan?.coordination, actor, v.id)).map((v) => v.id))}>Select UGVs</button>
      <span className="mono">{ids.length} selected</span>
      {ids.length > 0 && <>{menu}<button className="btn" onClick={() => useStore.getState().select(null)}>Clear</button></>}
      <span className="muted group-help">Ctrl+click or Shift+drag</span>
    </div>
    {context && ids.length > 0 && <div className="group-menu" role="menu" aria-label="Selected vehicle orders" style={{ left: context.x, top: context.y }}>
      <b>{ids.length} selected</b><span className="muted">Return interrupts current tasks.</span>{menu}<button className="btn" onClick={close}>Close</button>
    </div>}
    {assigning && <section className="group-dialog" aria-label="Assign selected tasks">
      <b>Assign deliveries to {ids.length} selected vehicles</b>
      <p className="muted">One task per free vehicle. Capacity, energy and route restrictions are checked. Vehicles hold if their link is lost.</p>
      <div className="group-task-list">{available.map((t) => <label key={t.id}><input type="checkbox" checked={tasks.includes(t.id)} onChange={(e) => setTasks(e.target.checked ? [...tasks, t.id] : tasks.filter((id) => id !== t.id))} />P{t.priority} · {t.label}</label>)}</div>
      <button className="btn approve" disabled={!live || pending || !ids.length || !tasks.length || tasks.some((id) => !available.some((t) => t.id === id))} onClick={() => command("assign")}>Assign {tasks.length} tasks</button>
      <button className="btn" onClick={() => setAssigning(false)}>Cancel</button>
    </section>}
    {(message || result) && <section className="group-receipts" aria-live="polite">
      {message && <p>{message}</p>}
      {result && <>
        <b>{result.results.filter((r) => r.state === "confirmed").length} accepted · {result.results.filter((r) => r.state === "rejected").length} rejected</b>
        <p className="muted">Acceptance confirms the order, not completion.</p>
        <details><summary>Orders by vehicle</summary><ul>{result.results.map((r) => <li key={r.vehicle} className={r.state === "rejected" ? "warn" : ""}>{r.vehicle}{r.task ? ` · ${r.task}` : ""}: {r.detail}</li>)}</ul></details>
        {result.unassignedTasks.length > 0 && <p className="warn">{result.unassignedTasks.length} tasks not assigned. Review the task list.</p>}
        <button className="btn" onClick={() => { useStore.setState({ groupResult: null }); setMessage(""); }}>Dismiss</button>
      </>}
    </section>}
  </div>;
}
