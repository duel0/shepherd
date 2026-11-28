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
  useEffect(() => {
    setSnapshot(null); setPage(0); setError("");
    if (!session) return;
    const controller = new AbortController();
    let active = true;
    let loading = false;
    const update = async () => {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch(`${location.protocol}//${location.hostname}:8787/api/after-action`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(`Review unavailable (${response.status})`);
        const value: unknown = await response.json();
        if (!isCurrentReview(value, session)) throw new Error("Waiting for this session's review. Try refreshing.");
        if (active && useStore.getState().session === session) { setSnapshot(value); setError(""); }
      } catch (e) {
        if (active && !controller.signal.aborted) setError(e instanceof Error ? e.message : "Review unavailable");
      } finally { loading = false; }
    };
    void update();
    const interval = setInterval(() => void update(), 5000);
    return () => { active = false; controller.abort(); clearInterval(interval); };
  }, [session, refresh]);
  const current = snapshot?.session === session ? snapshot : null;
  const result = current ? reviewEntries(current, filter, page) : null;
  return <section className="after-action" aria-label="After-action review">
    <div className="review-heading"><h3>Review the night</h3><button className="btn" onClick={() => setRefresh((n) => n + 1)}>Refresh</button></div>
    <p className="muted">Received reports, plans and decisions. Updates every 5 seconds.</p>
    {error && <p role="alert">{error}{current ? " Showing the last received review." : ""}</p>}
    {!current && !error && <p className="muted">Loading session history…</p>}
    {current && result && <>
      {(current.retention.droppedEntries > 0 || current.retention.droppedProposals > 0) && <p role="status">History is partial: {current.retention.droppedEntries} older records and {current.retention.droppedProposals} plans are no longer retained.</p>}
      <div className="review-filters" aria-label="History type">{FILTERS.map((kind) => <button key={kind} className={`btn ${filter === kind ? "on" : ""}`} aria-pressed={filter === kind} onClick={() => { setFilter(kind); setPage(0); }}>{LABELS[kind]}</button>)}</div>
      <ol className="review-timeline">{result.entries.map((entry) => <li key={entry.id}>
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
