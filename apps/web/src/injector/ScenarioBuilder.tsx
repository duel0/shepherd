import { useEffect, useRef, useState } from "react";
import { EVENT_KINDS, eventsFromBase, type Scenario, type ScenarioDraft, type ScenarioValidation, type ProposedEvent, type GenerationOutput } from "@shepherd/shared";
import { useStore } from "../store";
import { send } from "../ws";
import { acceptProposal, editDraft, proposalIsCurrent } from "./scenarioDraft";

interface Job { id: string; session: string; draftId: string; revision: number; status: string; proposal?: GenerationOutput; validation?: ScenarioValidation; error?: string }
interface Saved { id: string; scenario: Scenario; metadata: unknown }
interface Proposal { job: Job; requested: ScenarioDraft; session: string }
const root = () => `${location.protocol}//${location.hostname}:8787`;
function download(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const relative = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function ScenarioBuilder() {
  const session = useStore((s) => s.session);
  const current = useStore((s) => s.scenario?.id);
  const [list, setList] = useState<{ id: string; name: string }[]>([]);
  const [config, setConfig] = useState<{ provider: string; installed: boolean; configured: boolean; configurationError?: string }>();
  const [base, setBase] = useState<Scenario | null>(null);
  const [draft, setDraft] = useState<ScenarioDraft | null>(null);
  const [request, setRequest] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [validation, setValidation] = useState<ScenarioValidation | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<{ token: number; job?: string }>({ token: 0 });
  const baseToken = useRef(0);
  const draftRef = useRef(draft); draftRef.current = draft;
  const api = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${root()}/api/scenario-builder${path}`, { method,
      headers: { "x-shepherd-session": session ?? "", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? "Scenario request failed");
    if (useStore.getState().session !== session) throw new Error("Exercise session changed. Load a new draft.");
    return value;
  };
  const cancel = () => {
    const id = active.current.job;
    active.current = { token: active.current.token + 1 }; setBusy(false);
    if (id) void api(`/jobs/${id}`, undefined, "DELETE").catch(() => {});
  };
  useEffect(() => {
    setDraft(null); setBase(null); setProposal(null); setSaved(null); setHistory([]); setValidation(null); setError("");
    let disposed = false;
    if (session) {
      void api("/config").then((value) => { if (!disposed) setConfig(value); }).catch((e) => { if (!disposed) setError(e.message); });
      void fetch(`${root()}/api/scenarios`).then((r) => r.json()).then((v) => { if (!disposed) setList(v.scenarios ?? []); }).catch(() => {});
    }
    return () => { disposed = true; baseToken.current++; cancel(); };
  }, [session]);

  const loadBase = async (id: string) => {
    cancel(); const token = ++baseToken.current;
    setLoading(true); setDraft(null); setBase(null); setSaved(null); setHistory([]); setProposal(null); setValidation(null); setError("");
    try {
      const value = await api(`/bases/${encodeURIComponent(id)}`);
      if (token !== baseToken.current) return;
      const base = value.scenario as Scenario;
      // Imported timeline remains editable; explicit validation reports out-of-range legacy clocks.
      const events = eventsFromBase(base);
      const horizon = Math.max(2700, ...events.map((e) => Math.max(e.atSeconds, e.kind === "new-task" ? e.deadlineSeconds : 0)));
      const next: ScenarioDraft = { id: crypto.randomUUID(), baseId: id, baseHash: value.hash, revision: 0,
        name: `${base.name} — draft`.slice(0, 120), originalPrompt: "", events,
        settings: { durationSeconds: Math.min(21600, horizon), difficulty: "medium", allowedKinds: [...EVENT_KINDS] } };
      setBase(base); setDraft(next);
    } catch (e) { if (token === baseToken.current) setError((e as Error).message); }
    finally { if (token === baseToken.current) setLoading(false); }
  };
  const change = (changes: Parameters<typeof editDraft>[1]) => {
    setDraft((value) => value ? editDraft(value, changes) : value); setValidation(null); setSaved(null); setError("");
  };
  const generate = async () => {
    if (!draft || !session) return;
    const requested = draft.originalPrompt ? draft : editDraft(draft, { originalPrompt: request });
    if (!draft.originalPrompt) { setDraft(requested); draftRef.current = requested; }
    const token = ++active.current.token;
    active.current.job = undefined; setBusy(true); setError(""); setProposal(null);
    try {
      let job = await api("/jobs", { draft: requested, instruction: request }) as Job;
      if (active.current.token !== token) { void api(`/jobs/${job.id}`, undefined, "DELETE").catch(() => {}); return; }
      active.current.job = job.id;
      while (job.status === "running") {
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (active.current.token !== token) return;
        job = await api(`/jobs/${job.id}`);
      }
      if (active.current.token !== token) return;
      if (job.status !== "ready" || !job.proposal) throw new Error(job.error ?? "Generation ended without a proposal");
      if (job.session !== session || job.draftId !== requested.id || job.revision !== requested.revision) throw new Error("Proposal belongs to an older draft");
      setProposal({ job, requested, session });
    } catch (e) { if (active.current.token === token) setError((e as Error).message); }
    finally { if (active.current.token === token) { active.current.job = undefined; setBusy(false); } }
  };
  const validate = async () => {
    if (!draft) return;
    const requested = draft;
    try { const result = await api("/validate", { draft }); if (proposalIsCurrent(draftRef.current, requested, useStore.getState().session, session!)) setValidation(result); }
    catch (e) { setError((e as Error).message); }
  };
  const save = async () => {
    if (!draft) return;
    const requested = draft;
    try {
      const result = await api("/save", { draft, generationIds: history });
      if (proposalIsCurrent(draftRef.current, requested, useStore.getState().session, session!)) {
        setSaved(result); setValidation(result.metadata.validation); setError("");
        setList((list) => [...list, { id: result.id, name: result.scenario.name }]);
      }
    } catch (e) { setError((e as Error).message); }
  };
  const editEvent = (index: number, event: ProposedEvent) => change({ events: draft!.events.map((e, i) => i === index ? event : e) });
  const add = (kind: ProposedEvent["kind"]) => {
    if (!draft || !base) return;
    const common = { id: crypto.randomUUID(), atSeconds: Math.min(draft.settings.durationSeconds, (draft.events.at(-1)?.atSeconds ?? 0) + 60), rationale: "Manual event" };
    const event: ProposedEvent = kind === "battery-fault" ? { ...common, kind, vehicle: base.vehicles[0]?.id ?? "", energy: 0.25, note: "Battery fault" }
      : kind === "jamming" ? { ...common, kind, zone: base.zones[0]?.id ?? "", active: true }
      : { ...common, kind, from: base.sites[0]?.id ?? "", to: base.sites[1]?.id ?? "", cargo: { kind: "medical", kg: 100 }, priority: 2,
        deadlineSeconds: draft.settings.durationSeconds, label: "Resupply request" };
    change({ events: [...draft.events, event] });
  };
  const currentProposal = proposal && proposalIsCurrent(draft, proposal.requested, session, proposal.session);
  return <section className="ij-pane sb" aria-label="Scenario Builder">
    <div className="ij-h">SCENARIO BUILDER</div>
    <small className="muted">Edit a separate draft. The active exercise changes only when you launch.</small>
    <label>Base scenario<select value={draft?.baseId ?? ""} disabled={loading} onChange={(e) => {
      if (!draft || confirm("Replace this draft with the selected base?")) void loadBase(e.target.value);
    }}><option value="">Choose a base</option>{list.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    {!draft && <button className="btn" disabled={!current || loading} onClick={() => current && void loadBase(current)}>{loading ? "Loading…" : "Use active scenario as base"}</button>}
    {error && <p role="alert" className="sb-error">{error}</p>}
    {draft && base && <>
      <label>Name<input maxLength={120} value={draft.name} onChange={(e) => change({ name: e.target.value })} /></label>
      <div className="sb-row"><label>Duration (min)<input type="number" min={1} max={360} value={draft.settings.durationSeconds / 60} onChange={(e) => change({ settings: { ...draft.settings, durationSeconds: Math.round(Number(e.target.value) * 60) } })} /></label>
        <label>Difficulty<select value={draft.settings.difficulty} onChange={(e) => change({ settings: { ...draft.settings, difficulty: e.target.value as "low" | "medium" | "high" } })}>{["low", "medium", "high"].map((s) => <option key={s}>{s}</option>)}</select></label></div>
      <fieldset><legend>Allowed events</legend>{EVENT_KINDS.map((kind) => <label className="sb-check" key={kind}><input type="checkbox" checked={draft.settings.allowedKinds.includes(kind)} onChange={(e) => change({ settings: { ...draft.settings,
        allowedKinds: e.target.checked ? [...draft.settings.allowedKinds, kind] : draft.settings.allowedKinds.filter((k) => k !== kind) } })} />{kind}</label>)}</fieldset>
      <details><summary>Time and feasibility limits</summary><p>Maximum 6 hours, within the base’s local calendar day. Start seconds must be zero. Duration limits events and deadlines; it does not stop the exercise. Difficulty and mission completion are advisory.</p></details>
      <label>Describe the exercise or request a revision<textarea rows={4} maxLength={8000} value={request} placeholder="45 minutes, two battery faults and three supply requests. Keep one vehicle in reserve." onChange={(e) => setRequest(e.target.value)} /></label>
      <small className="muted">Provider: {config?.provider ?? "loading"}{config && (!config.installed || !config.configured) ? " · configure SDK and API key on the server; manual editing works" : ""}{config?.configurationError ? ` · ${config.configurationError}` : ""}</small>
      <div className="sb-actions"><button className="btn" disabled={busy || !request.trim() || !config?.installed || !config.configured} onClick={() => void generate()}>{busy ? "Generating…" : "Generate with AI"}</button>{busy && <button className="btn" onClick={cancel}>Cancel</button>}</div>
      {proposal && <article className="sb-proposal"><b>Proposal · {proposal.job.proposal!.events.length} events</b><p>{proposal.job.proposal!.explanation}</p>
        {!currentProposal && <p className="sb-warn">Draft changed. Generate a new proposal to apply it.</p>}
        <details><summary>Review proposed timeline</summary>{proposal.job.proposal!.events.map((e) => <p key={e.id}>+{relative(e.atSeconds)} · {e.kind} · {e.kind === "battery-fault" ? e.vehicle : e.kind === "jamming" ? e.zone : e.to}<br />
          {e.kind === "battery-fault" ? `${Math.round(e.energy * 100)}% remaining · ${e.note}` : e.kind === "jamming" ? (e.active ? "Activate jamming" : "Stop jamming")
            : `${e.from} → ${e.to} · ${e.cargo.kg} kg ${e.cargo.kind} · P${e.priority} · due +${relative(e.deadlineSeconds)} · ${e.label}`}<br /><small>{e.rationale}</small></p>)}</details>
        <Issues validation={proposal.job.validation ?? null} />
        <div className="sb-actions"><button className="btn" disabled={!currentProposal} onClick={() => {
          try { setDraft(acceptProposal(draft, proposal.requested, proposal.job.proposal!.events, session, proposal.session)); setHistory((h) => [...h, proposal.job.id]); setProposal(null); setValidation(proposal.job.validation ?? null); setSaved(null); }
          catch (e) { setError((e as Error).message); }
        }}>Accept into draft</button><button className="btn" onClick={() => setProposal(null)}>Discard</button></div>
      </article>}
      <div className="ij-h">DRAFT TIMELINE · {draft.events.length} EVENTS</div>
      <div className="sb-actions">{EVENT_KINDS.filter((k) => draft.settings.allowedKinds.includes(k)).map((kind) => <button key={kind} className="btn" disabled={draft.events.length >= 200 || (kind === "jamming" && !base.zones.length)} onClick={() => add(kind)}>+ {kind}</button>)}
        <button className="btn" onClick={() => change({ events: [...draft.events].sort((a, b) => a.atSeconds - b.atSeconds) })}>Sort by time</button></div>
      {draft.events.map((event, index) => <EventEditor key={event.id} event={event} base={base} change={(e) => editEvent(index, e)} remove={() => change({ events: draft.events.filter((_, i) => i !== index) })} />)}
      <Issues validation={validation} />
      <div className="sb-actions"><button className="btn" onClick={() => void validate()}>Validate</button><button className="btn" disabled={!!validation?.errors.length} onClick={() => void save()}>Save new version</button></div>
      {saved && <div className="sb-proposal"><b>Saved: {saved.scenario.name}</b><div className="sb-actions">
        <button className="btn" onClick={() => download(saved.scenario, `${saved.id}.json`)}>Export JSON</button>
        <button className="btn" onClick={() => download(saved.metadata, `${saved.id}.meta.json`)}>Export metadata</button>
        <button className="btn" onClick={() => { if (confirm(`Restart the exercise for everyone with “${saved.scenario.name}”?`)) {
          if (!send({ type: "reset", scenario: saved.id })) setError("Connection unavailable. Reconnect before launching.");
        } }}>Launch saved scenario</button>
      </div></div>}
    </>}
  </section>;
}

function Issues({ validation }: { validation: ScenarioValidation | null }) {
  if (!validation) return null;
  return <div aria-live="polite">{validation.errors.map((e, i) => <p className="sb-error" key={i}>{e.path}: {e.message}</p>)}
    {!validation.errors.length && <small>Validation passed.</small>}
    {validation.warnings.length > 0 && <details className="sb-warn"><summary>{validation.warnings.length} advisory warnings</summary>{validation.warnings.map((e, i) => <p key={i}>{e.path}: {e.message}</p>)}</details>}</div>;
}
function EventEditor({ event: e, base, change, remove }: { event: ProposedEvent; base: Scenario; change: (e: ProposedEvent) => void; remove: () => void }) {
  return <details className="sb-event"><summary>+{relative(e.atSeconds)} · {e.kind} · {e.kind === "battery-fault" ? e.vehicle : e.kind === "jamming" ? e.zone : e.to}</summary>
    <label>At (seconds from start)<input type="number" min={0} max={21600} step={1} value={e.atSeconds} onChange={(v) => change({ ...e, atSeconds: Number(v.target.value) })} /></label>
    {e.kind === "battery-fault" && <><label>Vehicle<select value={e.vehicle} onChange={(v) => change({ ...e, vehicle: v.target.value })}>{base.vehicles.map((v) => <option key={v.id}>{v.id}</option>)}</select></label>
      <label>Remaining battery (%)<input type="number" min={0} max={100} value={e.energy * 100} onChange={(v) => change({ ...e, energy: Number(v.target.value) / 100 })} /></label>
      <label>Note<input maxLength={240} value={e.note} onChange={(v) => change({ ...e, note: v.target.value })} /></label></>}
    {e.kind === "jamming" && <><label>Zone<select value={e.zone} onChange={(v) => change({ ...e, zone: v.target.value })}>{base.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select></label>
      <label className="sb-check"><input type="checkbox" checked={e.active} onChange={(v) => change({ ...e, active: v.target.checked })} />Jamming active</label></>}
    {e.kind === "new-task" && <><label>Loading site<select value={e.from} onChange={(v) => change({ ...e, from: v.target.value })}>{base.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Destination<select value={e.to} onChange={(v) => change({ ...e, to: v.target.value })}>{base.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <div className="sb-row"><label>Cargo<input maxLength={60} value={e.cargo.kind} onChange={(v) => change({ ...e, cargo: { ...e.cargo, kind: v.target.value } })} /></label>
        <label>kg<input type="number" min={0.1} max={100000} value={e.cargo.kg} onChange={(v) => change({ ...e, cargo: { ...e.cargo, kg: Number(v.target.value) } })} /></label></div>
      <div className="sb-row"><label>Priority<select value={e.priority} onChange={(v) => change({ ...e, priority: Number(v.target.value) })}>{[1, 2, 3, 4].map((p) => <option key={p}>{p}</option>)}</select></label>
        <label>Deadline (seconds)<input type="number" min={0} max={21600} value={e.deadlineSeconds} onChange={(v) => change({ ...e, deadlineSeconds: Number(v.target.value) })} /></label></div>
      <label>Label<input maxLength={240} value={e.label} onChange={(v) => change({ ...e, label: v.target.value })} /></label></>}
    <label>Rationale<input maxLength={240} value={e.rationale} onChange={(v) => change({ ...e, rationale: v.target.value })} /></label>
    <button className="btn" onClick={remove}>Remove event</button>
  </details>;
}
