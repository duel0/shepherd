import { useEffect, useState } from "react";
import { useStore } from "./store";
import { Scoreboard } from "./Scoreboard";
import { isCurrentReview, reviewEntries, type AfterActionSnapshot, type ReviewFilter } from "./review";
import { simDate, zuluHms } from "./time";

const FILTERS: ReviewFilter[] = ["all", "event", "proposal", "decision", "execution", "task"];
const LABELS: Record<ReviewFilter, string> = { all: "All", event: "Reports", proposal: "Plans", decision: "Decisions", execution: "Orders", task: "Tasks" };

export function AfterActionPanel() {
  const session = useStore((s) => s.session);
  const [snapshot, setSnapshot] = useState<AfterActionSnapshot | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [savedSession, setSavedSession] = useState("");
  const [saved, setSaved] = useState<{ session: string; scenario: { name: string }; t: number }[]>([]);
  const [saveStatus, setSaveStatus] = useState("");
  const base = `${location.protocol}//${location.hostname}:8787`;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${base}/api/reviews`, { signal: controller.signal, cache: "no-store" }).then(async (r) => {
      if (!r.ok) throw new Error("Saved sessions unavailable");
      const value = await r.json();
      if (!controller.signal.aborted) { setSaved(value.reviews); if (value.saveError) setSaveStatus(`Autosave failed: ${value.saveError}`); }
    }).catch((e) => { if (!controller.signal.aborted) setSaveStatus(e.message); });
    return () => controller.abort();
  }, [base, refresh, session]);
  useEffect(() => {
    setSnapshot(null); setPage(0); setError("");
    const targetSession = savedSession || session;
    if (!targetSession) return;
    const controller = new AbortController();
    let active = true;
    let loading = false;
    const update = async () => {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch(savedSession ? `${base}/api/reviews/${encodeURIComponent(savedSession)}` : `${base}/api/after-action`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(`Review unavailable (${response.status})`);
        const value: unknown = await response.json();
        if (!isCurrentReview(value, targetSession)) throw new Error("Waiting for this session's review. Try refreshing.");
        if (active && (savedSession || useStore.getState().session === session)) { setSnapshot(value); setError(""); }
      } catch (e) {
        if (active && !controller.signal.aborted) setError(e instanceof Error ? e.message : "Review unavailable");
      } finally { loading = false; }
    };
    void update();
    const interval = savedSession ? undefined : setInterval(() => void update(), 5000);
    return () => { active = false; controller.abort(); clearInterval(interval); };
  }, [session, savedSession, refresh, base]);
  const current = snapshot?.session === (savedSession || session) ? snapshot : null;
  const result = current ? reviewEntries(current, filter, page) : null;
  const save = async () => {
    const savingSession = session;
    setSaveStatus("Saving…");
    try {
      const response = await fetch(`${base}/api/after-action/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: savingSession }) });
      if (!response.ok) throw new Error(`Save failed (${response.status})`);
      if (useStore.getState().session !== savingSession) return;
      setSaveStatus("Session saved on this computer."); setRefresh((n) => n + 1);
    } catch (e) { setSaveStatus(e instanceof Error ? e.message : "Save failed"); }
  };
  const download = () => {
    if (!current) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(current, null, 2)], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = `shepherd-review-${current.session}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <section className="after-action" aria-label="After-action review">
    <div className="review-heading"><h3>Review the night</h3><button className="btn" onClick={() => setRefresh((n) => n + 1)}>Refresh</button></div>
    <label className="review-session">Session <select value={savedSession} onChange={(e) => { setSavedSession(e.target.value); setSaveStatus(""); }}><option value="">Live session</option>{saved.map((r) => <option key={r.session} value={r.session}>{r.scenario.name} · {Math.floor(r.t)}s · {r.session.slice(0, 8)}</option>)}</select></label>
    <p className="muted">{savedSession ? "Saved observations. The live mission is unchanged." : "Received reports. Autosaved every 5 seconds and before reset."}</p>
    <div className="review-actions">{!savedSession && <button className="btn" onClick={() => void save()}>Save session</button>}<button className="btn" disabled={!current} onClick={download}>Export JSON</button></div>
    {saveStatus && <p role="status">{saveStatus}</p>}
    {error && <p role="alert">{error}{current ? " Showing the last received review." : ""}</p>}
    {!current && !error && <p className="muted">Loading session history…</p>}
    {current && result && <>
      {current.brief && <section className="review-brief" aria-label="Session brief">
        <h3>Brief</h3><p>{current.brief.overview}</p>
        <ul>{current.brief.findings.map((f, i) => <li key={i}><p>{f.text}</p><p className="muted">{f.recommendation}</p>
          {f.evidence.map((id) => <button key={id} className="btn small" onClick={() => { setFilter("all"); setPage(Math.max(0, Math.floor(current.entries.findIndex((e) => e.id === id) / 40))); requestAnimationFrame(() => document.getElementById(`review-entry-${id}`)?.scrollIntoView({ block: "nearest" })); }}>Record {id}</button>)}
        </li>)}</ul><details><summary>Report limits</summary>{current.brief.limits.map((line) => <p className="muted" key={line}>{line}</p>)}</details>
      </section>}
      {(current.retention.droppedEntries > 0 || current.retention.droppedProposals > 0) && <p role="status">History is partial: {current.retention.droppedEntries} older records and {current.retention.droppedProposals} plans are no longer retained.</p>}
      <div className="review-filters" aria-label="History type">{FILTERS.map((kind) => <button key={kind} className={`btn ${filter === kind ? "on" : ""}`} aria-pressed={filter === kind} onClick={() => { setFilter(kind); setPage(0); }}>{LABELS[kind]}</button>)}</div>
      <ol className="review-timeline">{result.entries.map((entry) => <li key={entry.id} id={`review-entry-${entry.id}`}>
        <div className="mono muted">{zuluHms(simDate(current.scenario.start, entry.t))} · {LABELS[entry.kind]}</div>
        <p>{entry.title}</p>
        {entry.detail && <details><summary>Details</summary>{entry.detail.map((line, i) => <p className="muted" key={i}>{line}</p>)}</details>}
      </li>)}</ol>
      {!result.total && <p className="muted">No records of this type yet.</p>}
      <div className="review-heading"><button className="btn" disabled={result.page === 0} onClick={() => setPage(result.page - 1)}>Previous</button><span className="mono muted">{result.page + 1}/{result.pages} · {result.total} records</span><button className="btn" disabled={result.page + 1 >= result.pages} onClick={() => setPage(result.page + 1)}>Next</button></div>
      <h3>Mission results at {zuluHms(simDate(current.scenario.start, current.t))}</h3>
      <Scoreboard review={current} />
    </>}
  </section>;
}
