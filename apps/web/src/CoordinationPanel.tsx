import { useState } from "react";
import { DEMO_PRINCIPALS, type CoordinationMessage } from "@shepherd/shared";
import { useStore } from "./store";
import { send } from "./ws";

export function ControlBadge({ vehicle }: { vehicle: string }) {
  const state = useStore((s) => s.plan?.coordination);
  const c = state?.controls.find((c) => c.vehicle === vehicle);
  return c ? <small className="control-badge">Owner {c.owner ?? "unassigned"} · Control {c.controller}{c.controller !== (c.owner ?? "supervisor") ? " · LOAN" : ""}</small> : null;
}
export function CoordinationPanel() {
  const state = useStore((s) => s.plan?.coordination), identity = useStore((s) => s.identity);
  const tasks = useStore((s) => s.plan?.tasks), selected = useStore((s) => s.selectedIds), onlyMine = useStore((s) => s.onlyMine);
  const connected = useStore((s) => s.connected), suggestions = useStore((s) => s.plan?.loanSuggestions);
  const [target, setTarget] = useState("operator-a"), [vehicle, setVehicle] = useState(""), [task, setTask] = useState("");
  const [duration, setDuration] = useState(120), [purpose, setPurpose] = useState<"mission" | "relay">("mission"), [reason, setReason] = useState("Urgent mission support");
  if (!state) return null;
  const actor = identity.principal, supervisor = actor === "supervisor";
  type Command = CoordinationMessage extends infer T ? T extends { requestId: string } ? Omit<T, "requestId"> : never : never;
  const issue = (body: Command) => send({ ...body, requestId: crypto.randomUUID() } as CoordinationMessage);
  const urgent = (tasks ?? []).filter((t) => t.priority <= 2 && !["done", "failed"].includes(t.status) && state.missions.some((m) => m.task === t.id && m.operator === actor));
  const loans = state.loans.filter((l) => supervisor || l.owner === actor || l.borrower === actor).slice(-50).reverse();
  const choices = DEMO_PRINCIPALS.filter((p) => p.role !== "instructor");
  return <div className="coord-bar">
    <label>DEMO IDENTITY <select aria-label="Demo identity" value={actor ?? ""} onChange={(e) => { const url = new URL(location.href); url.searchParams.set("demo", e.target.value); location.assign(url.href); }}><option value="">Observer · choose identity</option>{DEMO_PRINCIPALS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <small className="muted">No authentication · ASK ALL</small>
    <label><input type="checkbox" checked={onlyMine} onChange={(e) => useStore.setState({ onlyMine: e.target.checked })} />My vehicles</label>
    <details className="coord-toggle"><summary>Coordination · {loans.filter((l) => ["requested", "approved", "active"].includes(l.status)).length} loans</summary>
      <section className="coord-panel" aria-label="Fleet coordination">
        <p>{state.operators.map((p) => `${p.name}: ${p.connected ? "connected" : "offline"}`).join(" · ")}</p>
        {supervisor && <details open><summary>Assignments</summary>
          <label>Assign {selected.length} selected vehicles to<select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Unassigned · supervisor</option>{choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <button className="btn" disabled={!connected || !selected.length} onClick={() => state.controls.filter((c) => selected.includes(c.vehicle)).forEach((c) => issue({ type: "assign-control", vehicle: c.vehicle, operator: target || null, revision: c.revision, reason: "Supervisor fleet assignment" }))}>Assign selected vehicles</button>
          <details><summary>Vehicle roster</summary>{state.controls.map((c) => <label className="coord-roster" key={c.vehicle}><input type="checkbox" checked={selected.includes(c.vehicle)} onChange={() => useStore.getState().select(c.vehicle, true)} />{c.vehicle} · {c.owner ?? "unassigned"} → {c.controller}</label>)}</details>
          <details><summary>Mission responsibility</summary>{(tasks ?? []).filter((t) => !["done", "failed"].includes(t.status)).map((t) => {
            const m = state.missions.find((m) => m.task === t.id); if (!m) return null;
            return <label key={t.id}>P{t.priority} · {t.label}<select value={m.operator} onChange={(e) => issue({ type: "assign-mission", task: t.id, operator: e.target.value, revision: m.revision, reason: "Supervisor mission assignment" })}>{choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>;
          })}</details>
        </details>}
        {actor && actor !== "instructor" && <details open><summary>Request a loan</summary>
          <label>Your P1/P2 mission<select value={task} onChange={(e) => setTask(e.target.value)}><option value="">Choose a mission</option>{urgent.map((t) => <option key={t.id} value={t.id}>P{t.priority} · {t.label}</option>)}</select></label>
          <label>External vehicle<select value={vehicle} onChange={(e) => setVehicle(e.target.value)}><option value="">Choose a vehicle</option>{state.controls.filter((c) => c.controller !== actor && c.controller === (c.owner ?? "supervisor")).map((c) => <option key={c.vehicle} value={c.vehicle}>{c.vehicle} · {c.owner ?? "supervisor"}</option>)}</select></label>
          <label>Purpose<select value={purpose} onChange={(e) => setPurpose(e.target.value as typeof purpose)}><option value="mission">Perform mission</option><option value="relay">Restore contact for assigned vehicle</option></select></label>
          <label>Maximum duration (exercise minutes)<input type="number" min={1} max={360} value={duration} onChange={(e) => setDuration(Number(e.target.value))} /></label>
          <label>Reason<input maxLength={240} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button className="btn" disabled={!connected || !vehicle || !task || !reason.trim()} onClick={() => issue({ type: "request-loan", vehicle, task, purpose, durationS: duration * 60, revision: state.revision, reason })}>Request and accept</button>
          <small>Both parties must consent. Requests reserve no vehicle.</small>
        </details>}
        {(suggestions ?? []).filter((s) => s.borrower === actor).map((s) => <article key={`${s.vehicle}:${s.task}`}><b>SHEPHERD: {s.vehicle} → {s.task}</b><p>{s.assessment.reason}</p><details><summary>Lender impact</summary>{s.assessment.impact}</details><button className="btn" onClick={() => { setVehicle(s.vehicle); setTask(s.task); setPurpose(s.purpose); }}>Review request</button></article>)}
        <h3>Loan queue</h3>{!loans.length && <p className="muted">No loan requests.</p>}
        {loans.map((l) => <article key={l.id} className="coord-loan"><b>{l.vehicle} · {l.status.toUpperCase()}</b>
          <p>{l.owner} → {l.borrower} · {l.task} · {l.purpose}</p><p>{l.assessment.reason}{l.assessment.etaS !== undefined ? ` · estimated ${Math.ceil(l.assessment.etaS / 60)} min` : ""}</p>
          <details><summary>Impact, duration and consent</summary><p>{l.assessment.impact}</p><p>Accepted: {l.accepted.join(", ")} · limit {Math.round(l.durationS / 60)} exercise min · consent window ends {new Date(l.expiresAt).toLocaleTimeString()}</p><p>{l.reason}</p></details>
          {l.outcome && <p>{l.outcome}</p>}
          {["requested", "approved"].includes(l.status) && <div className="coord-actions">{[l.owner, l.borrower].includes(actor ?? "") && !l.accepted.includes(actor!) && <button className="btn" onClick={() => issue({ type: "decide-loan", loan: l.id, revision: l.revision, action: "accept", reason: "Reviewed mission and lender impact" })}>Consent</button>}
            <button className="btn" onClick={() => issue({ type: "decide-loan", loan: l.id, revision: l.revision, action: actor === l.borrower ? "cancel" : "reject", reason: "Declined by operator" })}>{actor === l.borrower ? "Cancel" : "Reject"}</button></div>}
          {l.status === "active" && <><p>Control {l.borrower} · due at exercise +{Math.round((l.untilT ?? 0) / 60)} min</p><button className="btn" onClick={() => issue({ type: "decide-loan", loan: l.id, revision: l.revision, action: "return", reason: "Explicit return/revocation" })}>Return control</button><small>No return-to-base command is sent.</small></>}
        </article>)}
        <details><summary>Audit · {state.audit.length}</summary>{state.audit.slice(-100).reverse().map((e) => <p key={e.id}><small>{e.at} · {e.actor} · {e.action} · {e.vehicle ?? e.task} · {e.reason}</small></p>)}</details>
      </section>
    </details>
  </div>;
}
