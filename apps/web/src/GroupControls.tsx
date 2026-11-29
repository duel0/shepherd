import { useEffect, useRef, useState } from "react";
import { useStore } from "./store";
import { send } from "./ws";
import { connectionState } from "./connection";
import { menuMatchesSelection, placeVehicleMenu, type VehicleMenuAnchor, type VehicleMenuContext } from "./vehicleMenu";

export function GroupControls({ context, close, projectVehicle }: { context: VehicleMenuContext | null; close: () => void; projectVehicle: (id: string) => VehicleMenuAnchor | null }) {
  const plan = useStore((s) => s.plan);
  const session = useStore((s) => s.session);
  const result = useStore((s) => s.groupResult);
  const requestId = useStore((s) => s.groupRequestId);
  const connected = useStore((s) => s.connected);
  const lastTick = useStore((s) => s.lastTickAt);
  const [pending, setPending] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [taskVehicles, setTaskVehicles] = useState<string[]>([]);
  const taskSession = useRef<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [tasks, setTasks] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const available = plan?.tasks.filter((t) => t.type === "deliver" && t.status === "pending" && !t.assignee) ?? [];
  const live = connectionState(connected, lastTick, performance.now()) === "live";
  const menuIds = context?.selectedIds ?? [];
  useEffect(() => {
    if (!context) return;
    const current = useStore.getState();
    if (!menuMatchesSelection(context, current.selectedIds, current.session)) { close(); return; }
    const outside = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) close(); };
    document.addEventListener("pointerdown", outside, true);
    const unsubscribe = useStore.subscribe((state, previous) => {
      if ((state.selectedIds !== previous.selectedIds || state.session !== previous.session)
        && !menuMatchesSelection(context, state.selectedIds, state.session)) close();
    });
    let frame = 0;
    const follow = () => {
      const anchor = projectVehicle(context.vehicle), menu = menuRef.current;
      if (!menu) return;
      if (!anchor) { close(); return; }
      const visible = anchor.x >= 0 && anchor.y >= 0 && anchor.x <= anchor.width && anchor.y <= anchor.height;
      menu.style.visibility = visible ? "visible" : "hidden";
      if (visible) {
        const position = placeVehicleMenu(anchor, { width: menu.offsetWidth, height: menu.offsetHeight });
        menu.style.left = `${position.left}px`; menu.style.top = `${position.top}px`;
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => { document.removeEventListener("pointerdown", outside, true); unsubscribe(); cancelAnimationFrame(frame); };
  }, [context, close, projectVehicle]);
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
    const current = useStore.getState();
    if (action === "rtb" && (!context || !menuMatchesSelection(context, current.selectedIds, current.session))) { close(); return; }
    if (action === "assign" && taskSession.current !== current.session) { setAssigning(false); return; }
    const requestId = crypto.randomUUID();
    useStore.setState({ groupRequestId: requestId, groupResult: null });
    const sent = send({ type: "group-command", requestId, vehicles: [...(action === "assign" ? taskVehicles : menuIds)], action, ...(action === "assign" ? { tasks } : {}) });
    setPending(sent); setMessage(sent ? "Orders sent. Waiting for receipts…" : "Connection unavailable. No orders sent.");
    if (sent) { setAssigning(false); setTasks([]); close(); }
  };
  const menu = <>
    <button className="btn approve" disabled={!live || pending || !menuIds.length} title="Return interrupts current tasks" onClick={() => command("rtb")}>Return to base</button>
    <button className="btn" disabled={pending || !menuIds.length || !available.length} onClick={() => { setTaskVehicles([...menuIds]); taskSession.current = context!.session; setAssigning(true); close(); }}>Assign tasks</button>
  </>;
  return <div className="group-controls" onContextMenu={(e) => e.stopPropagation()}>
    {context && menuIds.length > 0 && <div ref={menuRef} className="group-menu" role="menu" aria-label={`Orders for ${context.vehicle}`} style={{ visibility: "hidden" }}>
      <b>{context.vehicle}{menuIds.length > 1 ? ` · ${menuIds.length} selected` : ""}</b><span className="muted">Return interrupts current tasks.</span>{menu}<button className="btn" onClick={close}>Close</button>
    </div>}
    {assigning && <section className="group-dialog" aria-label="Assign selected tasks">
      <b>Assign deliveries to {taskVehicles.length} selected vehicles</b>
      <p className="muted">One task per free vehicle. Capacity, energy and route restrictions are checked. Vehicles hold if their link is lost.</p>
      <div className="group-task-list">{available.map((t) => <label key={t.id}><input type="checkbox" checked={tasks.includes(t.id)} onChange={(e) => setTasks(e.target.checked ? [...tasks, t.id] : tasks.filter((id) => id !== t.id))} />P{t.priority} · {t.label}</label>)}</div>
      <button className="btn approve" disabled={!live || pending || !taskVehicles.length || !tasks.length || tasks.some((id) => !available.some((t) => t.id === id))} onClick={() => command("assign")}>Assign {tasks.length} tasks</button>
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
