// PLAN tab: proposals to decide on (with reasons, alternatives and what-if-rejected),
// active operator constraints, and the task board.
import { useState } from "react";
import type { Authority, Change, Issue, Proposal, Task } from "@shepherd/shared";
import { useStore } from "./store";
import { send } from "./ws";
import { ago, localHms, simDate, zuluHm } from "./time";
import { Compare, Handoff, Timeline } from "./PlanViz";
import { DecidedIssue, GLOSSARY, phaseOf, StoryView } from "./Story";

const KIND: Record<Change["kind"], { label: string; cls: string }> = {
  rtb: { label: "RTB", cls: "k-rtb" },
  assign: { label: "TASK", cls: "k-assign" },
  relay: { label: "RELAY", cls: "k-relay" },
  recon: { label: "RECON", cls: "k-recon" },
  recovery: { label: "RECOVERY", cls: "k-recovery" },
  search: { label: "SEARCH", cls: "k-search" },
};

/** Badge on a decided step; "superseded" means a newer plan replaced it. */
const STATUS_WORD: Record<Change["status"], string> = {
  pending: "WAITING", approved: "APPROVED", rejected: "REJECTED", overridden: "CHANGED BY YOU", superseded: "REPLACED",
};

const AUTHORITY: { level: Authority; label: string; help: string }[] = [
  { level: "ask-all", label: "ASK ALL", help: "Every action needs your approval." },
  { level: "routine", label: "ROUTINE AUTO", help: "SHEPHERD acts alone on routine fixes and asks you when something must be given up." },
  { level: "auto", label: "AUTO + REPORT", help: "SHEPHERD acts on its own and reports what it did." },
];

function AuthoritySwitch({ level }: { level: Authority }) {
  const [asking, setAsking] = useState<Authority | null>(null);
  const cur = AUTHORITY.find((a) => a.level === level) ?? AUTHORITY[0];
  const rank = (l: Authority) => AUTHORITY.findIndex((a) => a.level === l);
  const pick = (l: Authority) => {
    if (l === level) return setAsking(null);
    // Giving SHEPHERD more authority is deliberate: confirm first. Taking it back is immediate.
    if (rank(l) > rank(level)) setAsking(l);
    else { setAsking(null); send({ type: "set-authority", level: l }); }
  };
  const target = asking ? AUTHORITY.find((a) => a.level === asking)! : null;
  return (
    <div className="authority">
      <div className="label">SHEPHERD MAY</div>
      <div className="auth-seg mono" role="radiogroup" aria-label="Delegated authority">
        {AUTHORITY.map((a) => (
          <button key={a.level} role="radio" aria-checked={a.level === level}
            className={`${a.level === level ? "on" : ""} ${a.level === asking ? "asking" : ""}`} onClick={() => pick(a.level)}>{a.label}</button>
        ))}
      </div>
      {target ? (
        <div className="auth-confirm">
          <p><b>{target.label}:</b> {target.help} Plans already waiting stay with you.</p>
          <button className="btn approve" onClick={() => { send({ type: "set-authority", level: target.level }); setAsking(null); }}>CONFIRM</button>
          <button className="btn" onClick={() => setAsking(null)}>CANCEL</button>
        </div>
      ) : (
        <div className="auth-help muted">{cur.help}</div>
      )}
    </div>
  );
}

const pendingIn = (p: Proposal, i: Issue) => i.changeIds.some((id) => p.changes.find((c) => c.id === id)?.status === "pending");
/** Most urgent first: life-critical, then robots at risk, lost contact, deliveries, recoveries. */
const URGENCY: Record<Issue["kind"], number> = { energy: 1, comms: 2, task: 3, recovery: 4 };
const urgency = (i: Issue) => (i.needsYou?.some((w) => w.startsWith("P1")) ? 0 : URGENCY[i.kind]);
/** most urgent first: life-critical and kind, then whichever must be decided soonest */
const byUrgency = (a: Issue, b: Issue) => urgency(a) - urgency(b) || (a.decideBy ?? Infinity) - (b.decideBy ?? Infinity);

export function PlanPanel() {
  const plan = useStore((s) => s.plan);
  const [help, setHelp] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const t = useStore((s) => s.t);
  if (!plan) return <aside className="panel plan"><div className="muted">connecting…</div></aside>;
  const open = [...plan.proposals].reverse().filter((p) => p.changes.some((c) => c.status === "pending"));
  // Every decided problem stays readable: being carried out, or finished / declined.
  const decided = [...plan.proposals].reverse().flatMap((p) => p.issues.map((issue) => ({ p, issue, phase: phaseOf(p, issue) })));
  const underway = decided.filter((d) => d.phase === "underway");
  const finished = decided.filter((d) => d.phase === "done" || d.phase === "declined");
  const queue = open.flatMap((p) => p.issues.filter((i) => pendingIn(p, i)).map((issue) => ({ p, issue }))).sort((a, b) => byUrgency(a.issue, b.issue));
  const pendingCount = queue.length;
  const focusId = queue[0]?.issue.id;
  return (
    <aside className="panel plan">
      <div className="plan-head">
        <span className="label">DECISIONS</span>
        <span className={`mono ${pendingCount ? "accent" : "muted"}`}>{pendingCount ? `${pendingCount} need${pendingCount === 1 ? "s" : ""} you` : "nothing pending"}</span>
        <button className={`help-btn mono ${help ? "on" : ""}`} onClick={() => setHelp(!help)} title="What do these words mean?">?</button>
      </div>
      {help && (
        <dl className="glossary">
          <p>SHEPHERD watches every vehicle. When something goes wrong it suggests what to do. You say yes or no.</p>
          {GLOSSARY.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
        </dl>
      )}
      <AuthoritySwitch level={plan.authority ?? "ask-all"} />
      {open.map((p) => <ProposalCard key={p.id} p={p} focusId={focusId} />)}
      {!open.length && <div className="plan-empty muted">Nothing to decide. SHEPHERD is watching the fleet and will ask you when something goes wrong.</div>}

      {underway.length > 0 && (
        <section className="decided-list">
          <div className="label">IN PROGRESS <span className="muted">· approved, live</span></div>
          {underway.map((d) => <DecidedIssue key={d.issue.id} {...d} />)}
        </section>
      )}
      {finished.length > 0 && (
        <section className="decided-list">
          <div className="label">HISTORY <span className="muted">· {finished.length} decided · click to re-read</span></div>
          {finished.slice(0, showAll ? undefined : 6).map((d) => <DecidedIssue key={d.issue.id} {...d} />)}
          {finished.length > 6 && <button className="link-btn mono" onClick={() => setShowAll(!showAll)}>{showAll ? "SHOW LESS" : `SHOW ALL ${finished.length}`}</button>}
        </section>
      )}

      {plan.constraints.length > 0 && (
        <section className="constraints">
          <div className="label">YOUR RESTRICTIONS</div>
          {plan.constraints.map((c) => (
            <div key={c.id} className="constraint">
              <span className="c-kind mono">{c.kind === "avoid-route" ? "AVOID" : c.kind === "block-route" ? "NEVER" : "NOT USED"}</span>
              <span>{c.label}</span>
              <button title="Remove this restriction" onClick={() => send({ type: "remove-constraint", id: c.id })}>✕</button>
            </div>
          ))}
        </section>
      )}


    </aside>
  );
}

function ProposalCard({ p, focusId }: { p: Proposal; focusId?: string }) {
  const start = useStore((s) => s.scenario?.start);
  const [how, setHow] = useState(false);
  const openIssues = p.issues.filter((i) => i.changeIds.some((id) => p.changes.find((c) => c.id === id)?.status === "pending")).length;
  const s = p.search;
  const gain = s.greedyCost > 0 ? Math.round((1 - s.cost / s.greedyCost) * 100) : 0;
  return (
    <section className="proposal">
      <header>
        <div>
          <div className="p-label">{p.label}</div>
          <div className="mono muted p-meta">
            {p.issues.length} problem{p.issues.length > 1 ? "s" : ""} · best of {s.possiblePlans} possible plans · worked out in {p.solveMs} ms</div>
          <div className="mono muted p-meta">{start ? zuluHm(simDate(start, p.createdT)) : ""}
          </div>
        </div>
        {openIssues > 1 && <button className="btn approve" onClick={() => send({ type: "approve-all", proposalId: p.id })}>✓ YES TO ALL</button>}
      </header>
      {p.issues.filter((i) => pendingIn(p, i)).sort(byUrgency).map((i) => <IssueCard key={i.id} p={p} issue={i} compact={i.id !== focusId} />)}
      <button className="how mono" onClick={() => setHow(!how)}>
        {how ? "▾" : "▸"} HOW SHEPHERD CHOSE · best of {s.possiblePlans} plan{s.possiblePlans > 1 ? "s" : ""}{gain > 0 ? ` · ${gain}% better than a quick first pick` : ""}
      </button>
      {how && (
        <div className="how-body">
          <div><span className="label">TRIGGERED BY</span> {p.triggers.join(" · ")}</div>
          <div><span className="label">METHOD</span> {s.method}</div>
          <div><span className="label">JOBS TO FILL</span> {s.needs} (who takes each delivery, relay or search, or leave it waiting)</div>
          <div><span className="label">PLANS CHECKED</span> {s.possiblePlans} possible · {s.nodes} partial plans explored · a better plan found {s.plansEvaluated} times</div>
          <div><span className="label">PLAN COST</span> {s.cost} (quick first pick: {s.greedyCost}{s.cost === s.greedyCost ? ", same plan here" : ""})</div>
          <div className="muted">Plan cost is a score; lower is better. It adds travel time (weighted by priority), lateness (weighted by urgency), tasks dropped and battery risk. Work left undone adds a penalty by priority. The quick first pick takes the most valuable job first and gives it the best free vehicle.</div>
        </div>
      )}
    </section>
  );
}

function issueStatus(p: Proposal, issue: Issue): Change["status"] {
  const st = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)?.status ?? "pending");
  if (st.includes("pending")) return "pending";
  if (st.includes("overridden")) return "overridden";
  if (st.every((x) => x === "superseded")) return "superseded";
  if (st.every((x) => x === "approved")) return "approved";
  return st.includes("approved") ? "approved" : "rejected";
}

function IssueCard({ p, issue, compact = false }: { p: Proposal; issue: Issue; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [steps, setSteps] = useState(false);
  const [menu, setMenu] = useState(false);
  const [details, setDetails] = useState(!issue.story);
  const setHover = useStore((s) => s.setHoverChange);
  const showOnMap = useStore((s) => s.showOnMap);
  const status = issueStatus(p, issue);
  const changes = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)!).filter(Boolean);
  const main = changes.find((c) => c.kind === "assign" || c.kind === "relay");
  const decide = (action: "approve" | "reject", override?: "avoid-route" | "block-route" | "exclude-vehicle") => {
    setMenu(false);
    send({ type: "decide-issue", proposalId: p.id, issueId: issue.id, action, override });
  };
  return (
    <div className={`issue ${status} k-${issue.kind}`} onMouseEnter={() => setHover(issue.changeIds.join("|"))} onMouseLeave={() => setHover(null)}>
      {status !== "pending" && <span className={`ch-status mono ${status}`}>{STATUS_WORD[status]}</span>}
      {compact && !expanded && issue.story ? (
        <button className="issue-line" onClick={() => setExpanded(true)} title="Open">
          <span className="il-head">{issue.story.headline}</span>
          <span className="il-res muted">{issue.story.result}</span>
        </button>
      ) : (
        <>
          {issue.story && <StoryView issue={issue} p={p} />}
          {issue.story && status === "pending" && <Handoff changes={changes} />}
        </>
      )}
      {status === "pending" && (issue.needsYou?.length ?? 0) > 0 && (
        <div className="needs-you"><span className="mono">NEEDS YOU</span>{issue.needsYou!.join(" · ")}</div>
      )}
      {status === "pending" && issue.decideBy !== undefined && (
        <DecideBy t={issue.decideBy} why={issue.decideByWhy} />
      )}
      {details && (!compact || expanded) && (
        <div className={issue.story ? "expert" : ""}>
          <div className="i-row problem"><span className="i-tag mono">PROBLEM</span><p>{issue.problem}</p></div>
          <div className="i-row why"><span className="i-tag mono">WHY</span><p>{issue.cause}</p></div>
          <div className="i-row solution"><span className="i-tag mono">ACTION</span><p>{issue.solution}</p></div>
          {status === "pending" && (
            <>
              {!issue.story && <Handoff changes={changes} />}
              {main?.whyNot && <div className="i-row choice"><span className="i-tag mono">CHOICE</span><p>{main.whyNot}</p></div>}
              <Timeline changes={changes} createdT={p.createdT} />
            </>
          )}
        </div>
      )}
      <div className="ch-actions">
        {status === "pending" && (
          <>
            <button className="btn approve" onClick={() => decide("approve")}>✓ {issue.story ? "YES, DO IT" : "APPROVE"}</button>
            <div className="reject-wrap">
              <button className="btn reject" onClick={() => setMenu(!menu)}>✗ {issue.story ? "NO" : "REJECT"} ▾</button>
              {menu && (
                <div className="reject-menu">
                  <button onClick={() => decide("reject")}>No, don't do this</button>
                  {main?.kind === "assign" && main.path && (
                    <>
                    <button onClick={() => decide("reject", "avoid-route")}>Avoid this route if possible</button>
                    <button onClick={() => decide("reject", "block-route")}>Never use this route</button>
                    </>
                  )}
                  {main && <button onClick={() => decide("reject", "exclude-vehicle")}>Use another vehicle, not {main.vehicle}</button>}
                </div>
              )}
            </div>
          </>
        )}
        {issue.story && issue.story.focus.length > 0 && (
          <button className="link-btn mono" onClick={() => { showOnMap(issue.story!.focus); setHover(issue.changeIds.join("|")); }} title="Zoom the map to this problem">◎ MAP</button>
        )}
        {issue.story && (!compact || expanded) && <button className="link-btn mono" onClick={() => setDetails(!details)}>{details ? "▾" : "▸"} DETAILS</button>}
        {compact && !expanded && <button className="link-btn mono" onClick={() => setExpanded(true)}>▸ OPEN</button>}
        {details && <button className="steps-toggle mono" onClick={() => setSteps(!steps)}>{steps ? "▾" : "▸"} STEPS ({changes.length})</button>}
      </div>
      {details && steps && changes.map((c) => <ChangeCard key={c.id} p={p} c={c} />)}
    </div>
  );
}

function ChangeCard({ p, c }: { p: Proposal; c: Change }) {
  const [alts, setAlts] = useState(false);
  const [menu, setMenu] = useState(false);
  const setHover = useStore((s) => s.setHoverChange);
  const select = useStore((s) => s.select);
  const decided = c.status !== "pending";
  const decide = (action: "approve" | "reject", extra: { override?: "avoid-route" | "block-route" | "exclude-vehicle"; alternative?: string } = {}) => {
    setMenu(false);
    send({ type: "decide", proposalId: p.id, changeId: c.id, action, ...extra });
  };
  return (
    <div
      className={`change ${c.status}`}
      onMouseEnter={() => setHover(c.id)}
      onMouseLeave={() => setHover(null)}
    >
      <div className="ch-top">
        <span className={`ch-kind mono ${KIND[c.kind].cls}`}>{KIND[c.kind].label}</span>
        <button className="ch-title" onClick={() => select(c.vehicle)} title="Show vehicle">{c.title}</button>
        {decided && <span className={`ch-status mono ${c.status}`}>{STATUS_WORD[c.status]}</span>}
      </div>
      <div className="ch-summary">{c.summary}</div>
      {!decided && (
        <>
          <ul className="reasons">
            {c.reasons.map((r, i) => (
              <li key={i} className={r.tone ?? ""}><span className="r-label">{r.label}</span><span className="r-value">{r.value}</span></li>
            ))}
          </ul>
          {c.cost !== undefined ? (
            <Compare c={c} onUse={(vehicle) => decide("approve", { alternative: vehicle })} />
          ) : c.alternatives.length > 0 && (
            <>
              <button className="alts-toggle mono" onClick={() => setAlts(!alts)}>
                {alts ? "▾" : "▸"} OTHER OPTIONS ({c.alternatives.length})
              </button>
              {alts && (
                <ul className="alts">
                  {c.alternatives.map((a) => (
                    <li key={a.vehicle} className={a.feasible ? "" : "infeasible"}>
                      <span className="mono a-veh">{a.vehicle}</span>
                      <span className="a-note">{a.value !== "—" ? `${a.value} · ` : ""}{a.note}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          <div className="if-rejected"><span className="label">IF REJECTED</span> {c.ifRejected}</div>
          <div className="ch-actions">
            <button className="btn approve" onClick={() => decide("approve")}>✓ APPROVE</button>
            <div className="reject-wrap">
              <button className="btn reject" onClick={() => setMenu(!menu)}>✗ REJECT ▾</button>
              {menu && (
                <div className="reject-menu">
                  <button onClick={() => decide("reject")}>No, don't do this</button>
                  {c.kind === "assign" && c.path && (
                    <>
                    <button onClick={() => decide("reject", { override: "avoid-route" })}>Avoid this route if possible</button>
                    <button onClick={() => decide("reject", { override: "block-route" })}>Never use this route</button>
                    </>
                  )}
                  <button onClick={() => decide("reject", { override: "exclude-vehicle" })}>Use another vehicle, not {c.vehicle}</button>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

const STATUS_ORDER: Record<Task["status"], number> = { pending: 0, assigned: 1, done: 2, failed: 3 };

export function TaskBoard({ tasks, t }: { tasks: Task[]; t: number }) {
  const vehicles = useStore((s) => s.vehicles);
  const start = useStore((s) => s.scenario?.start);
  const select = useStore((s) => s.select);
  const sorted = [...tasks].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.priority - b.priority);
  return (
    <section className="tasks">
      <div className="label">TASKS <span className="muted">{tasks.filter((x) => x.status !== "done").length} open · {tasks.filter((x) => x.status === "done").length} done</span></div>
      {sorted.map((task) => {
        const v = task.assignee ? vehicles.find((x) => x.id === task.assignee) : undefined;
        const eta = v?.contact && task.type === "deliver" && task.status === "assigned"
          ? v.activity === "unload" ? v.activityUntilT : v.activity === "load" ? undefined : v.etaS !== undefined ? t + v.etaS + 120 : undefined
          : undefined;
        const late = eta !== undefined && task.deadline !== undefined && eta > task.deadline;
        return (
          <div key={task.id} className={`task ${task.status}`} title={`Done when: ${task.completion}`}>
            <span className={`prio p${task.priority}`}>P{task.priority}</span>
            <div className="task-body">
              <div className="task-label">{task.label}</div>
              <div className="muted">Done when: {task.completion}</div>
              <div className="mono muted task-meta">
                <span className={`t-status ${task.status}`}>{task.status.toUpperCase()}</span>
                {task.assignee && <button className="t-veh" onClick={() => select(task.assignee!)}>{task.assignee}</button>}
                {v?.contact && v.activity && <span> · {v.activity === "load" ? "loading" : "unloading"}</span>}
                {eta !== undefined && start && <span className={late ? "crit" : ""}> · ETA {zuluHm(simDate(start, eta))}</span>}
                {task.deadline !== undefined && start && <span> · due {zuluHm(simDate(start, task.deadline))}</span>}
                {task.status === "done" && task.doneT !== undefined && <span> · done {ago(t - task.doneT)} ago</span>}
                {v && !v.contact && <span className="crit"> · NO CONTACT</span>}
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** "DECIDE BY 03:14 · in 4 min": turns red in the last 3 minutes. */
function DecideBy({ t: by, why }: { t: number; why?: string }) {
  const t = useStore((s) => s.t);
  const start = useStore((s) => s.scenario?.start);
  const left = by - t;
  return (
    <div className={`decide-by mono ${left < 180 ? "urgent" : ""}`} title={why}>
      DECIDE BY {start ? localHms(simDate(start, by)).slice(0, 5) : ""} · {left > 0 ? `in ${Math.max(1, Math.round(left / 60))} min` : "now"}{why ? <span> · {why}</span> : null}
    </div>
  );
}
