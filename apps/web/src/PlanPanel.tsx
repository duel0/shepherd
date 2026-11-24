// PLAN tab: proposals to decide on (with reasons, alternatives and what-if-rejected),
// active operator constraints, and the task board.
import { useState } from "react";
import type { Change, Issue, Proposal, Task } from "@shepherd/shared";
import { useStore } from "./store";
import { send } from "./ws";
import { ago, simDate, zuluHm } from "./time";

const KIND: Record<Change["kind"], { label: string; cls: string }> = {
  rtb: { label: "RTB", cls: "k-rtb" },
  assign: { label: "TASK", cls: "k-assign" },
  relay: { label: "RELAY", cls: "k-relay" },
  recon: { label: "RECON", cls: "k-recon" },
  recovery: { label: "RECOVERY", cls: "k-recovery" },
};

export function PlanPanel() {
  const plan = useStore((s) => s.plan);
  const t = useStore((s) => s.t);
  if (!plan) return <aside className="panel plan"><div className="muted">connecting…</div></aside>;
  const open = [...plan.proposals].reverse().filter((p) => p.changes.some((c) => c.status === "pending"));
  const closed = [...plan.proposals].reverse().filter((p) => !p.changes.some((c) => c.status === "pending"));
  const pendingCount = open.reduce((n, p) => n + p.changes.filter((c) => c.status === "pending").length, 0);
  return (
    <aside className="panel plan">
      <div className="plan-head">
        <span className="label">DECISIONS</span>
        <span className={`mono ${pendingCount ? "accent" : "muted"}`}>{pendingCount ? `${pendingCount} awaiting you` : "nothing pending"}</span>
      </div>
      {open.map((p) => <ProposalCard key={p.id} p={p} />)}
      {!open.length && <div className="plan-empty muted">SHEPHERD is monitoring the fleet. New proposals appear here when conditions change.</div>}

      {plan.constraints.length > 0 && (
        <section className="constraints">
          <div className="label">YOUR CONSTRAINTS</div>
          {plan.constraints.map((c) => (
            <div key={c.id} className="constraint">
              <span className="c-kind mono">{c.kind === "avoid-route" ? "AVOID" : "EXCLUDE"}</span>
              <span>{c.label}</span>
              <button title="Lift this constraint" onClick={() => send({ type: "remove-constraint", id: c.id })}>✕</button>
            </div>
          ))}
        </section>
      )}

      <TaskBoard tasks={plan.tasks} t={t} />

      {closed.length > 0 && (
        <section className="history">
          <div className="label">DECIDED</div>
          {closed.slice(0, 6).map((p) => (
            <div key={p.id} className="hist-row mono">
              <span>{p.label}</span>
              <span className="muted">{p.changes.map((c) => c.status === "approved" ? "✓" : c.status === "overridden" ? "⟲" : c.status === "superseded" ? "–" : "✗").join(" ")}</span>
              <span className="muted">{p.solveMs} ms</span>
            </div>
          ))}
        </section>
      )}
    </aside>
  );
}

function ProposalCard({ p }: { p: Proposal }) {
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
            {start ? zuluHm(simDate(start, p.createdT)) : ""} · {p.issues.length} problem{p.issues.length > 1 ? "s" : ""} · solved in <b>{p.solveMs} ms</b>
          </div>
        </div>
        {openIssues > 1 && <button className="btn approve" onClick={() => send({ type: "approve-all", proposalId: p.id })}>✓ APPROVE ALL</button>}
      </header>
      <div className="p-trigger mono">TRIGGER · {p.triggers.join(" · ")}</div>
      {p.issues.map((i) => <IssueCard key={i.id} p={p} issue={i} />)}
      <button className="how mono" onClick={() => setHow(!how)}>
        {how ? "▾" : "▸"} HOW THIS PLAN WAS CHOSEN · optimal of {s.possiblePlans} plan{s.possiblePlans > 1 ? "s" : ""}{gain > 0 ? ` · ${gain}% better than greedy` : ""}
      </button>
      {how && (
        <div className="how-body">
          <div><span className="label">METHOD</span> {s.method}</div>
          <div><span className="label">DECISIONS</span> {s.needs} (who takes each delivery / relay, or leave it waiting)</div>
          <div><span className="label">SEARCH SPACE</span> {s.possiblePlans} complete plans · {s.nodes} nodes visited · {s.plansEvaluated} improved the best so far</div>
          <div><span className="label">PLAN COST</span> {s.cost} (greedy: {s.greedyCost}{s.cost === s.greedyCost ? ", same plan here" : ""})</div>
          <div className="muted">Cost = priority-weighted travel time + lateness × urgency + cost of dropping other tasks + energy risk; unserved work is penalised by priority.</div>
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

function IssueCard({ p, issue }: { p: Proposal; issue: Issue }) {
  const [steps, setSteps] = useState(false);
  const [menu, setMenu] = useState(false);
  const setHover = useStore((s) => s.setHoverChange);
  const status = issueStatus(p, issue);
  const changes = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)!).filter(Boolean);
  const main = changes.find((c) => c.kind === "assign" || c.kind === "relay");
  const decide = (action: "approve" | "reject", override?: "avoid-route" | "exclude-vehicle") => {
    setMenu(false);
    send({ type: "decide-issue", proposalId: p.id, issueId: issue.id, action, override });
  };
  return (
    <div className={`issue ${status} k-${issue.kind}`} onMouseEnter={() => setHover(issue.changeIds.join("|"))} onMouseLeave={() => setHover(null)}>
      {status !== "pending" && <span className={`ch-status mono ${status}`}>{status.toUpperCase()}</span>}
      <div className="i-row problem"><span className="i-tag mono">PROBLEM</span><p>{issue.problem}</p></div>
      <div className="i-row why"><span className="i-tag mono">WHY</span><p>{issue.cause}</p></div>
      <div className="i-row solution"><span className="i-tag mono">SOLUTION</span><p>{issue.solution}</p></div>
      <div className="ch-actions">
        {status === "pending" && (
          <>
            <button className="btn approve" onClick={() => decide("approve")}>✓ APPROVE</button>
            <div className="reject-wrap">
              <button className="btn reject" onClick={() => setMenu(!menu)}>✗ REJECT ▾</button>
              {menu && (
                <div className="reject-menu">
                  <button onClick={() => decide("reject")}>Reject this solution</button>
                  {main?.kind === "assign" && main.path && (
                    <button onClick={() => decide("reject", "avoid-route")}>Route is under observation → re-plan around it</button>
                  )}
                  {main && <button onClick={() => decide("reject", "exclude-vehicle")}>Don't use {main.vehicle} → re-plan</button>}
                </div>
              )}
            </div>
          </>
        )}
        <button className="steps-toggle mono" onClick={() => setSteps(!steps)}>{steps ? "▾" : "▸"} STEPS ({changes.length})</button>
      </div>
      {steps && changes.map((c) => <ChangeCard key={c.id} p={p} c={c} />)}
    </div>
  );
}

function ChangeCard({ p, c }: { p: Proposal; c: Change }) {
  const [alts, setAlts] = useState(false);
  const [menu, setMenu] = useState(false);
  const setHover = useStore((s) => s.setHoverChange);
  const select = useStore((s) => s.select);
  const decided = c.status !== "pending";
  const decide = (action: "approve" | "reject", extra: { override?: "avoid-route" | "exclude-vehicle"; alternative?: string } = {}) => {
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
        {decided && <span className={`ch-status mono ${c.status}`}>{c.status.toUpperCase()}</span>}
      </div>
      <div className="ch-summary">{c.summary}</div>
      {!decided && (
        <>
          <ul className="reasons">
            {c.reasons.map((r, i) => (
              <li key={i} className={r.tone ?? ""}><span className="r-label">{r.label}</span><span className="r-value">{r.value}</span></li>
            ))}
          </ul>
          {c.alternatives.length > 0 && (
            <button className="alts-toggle mono" onClick={() => setAlts(!alts)}>
              {alts ? "▾" : "▸"} ALTERNATIVES CONSIDERED ({c.alternatives.length})
            </button>
          )}
          {alts && (
            <ul className="alts">
              {c.alternatives.map((a) => (
                <li key={a.vehicle} className={a.feasible ? "" : "infeasible"}>
                  <span className="mono a-veh">{a.vehicle}</span>
                  <span className="a-note">{a.value !== "—" ? `${a.value} · ` : ""}{a.note}</span>
                  {a.feasible && (c.kind === "assign" || c.kind === "relay") && (
                    <button className="btn small" onClick={() => decide("approve", { alternative: a.vehicle })} title="Approve with this vehicle instead">USE</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="if-rejected"><span className="label">IF REJECTED</span> {c.ifRejected}</div>
          <div className="ch-actions">
            <button className="btn approve" onClick={() => decide("approve")}>✓ APPROVE</button>
            <div className="reject-wrap">
              <button className="btn reject" onClick={() => setMenu(!menu)}>✗ REJECT ▾</button>
              {menu && (
                <div className="reject-menu">
                  <button onClick={() => decide("reject")}>Reject this change</button>
                  {c.kind === "assign" && c.path && (
                    <button onClick={() => decide("reject", { override: "avoid-route" })}>Override: route is under observation → re-plan</button>
                  )}
                  <button onClick={() => decide("reject", { override: "exclude-vehicle" })}>Override: don't use {c.vehicle} → re-plan</button>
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

function TaskBoard({ tasks, t }: { tasks: Task[]; t: number }) {
  const vehicles = useStore((s) => s.vehicles);
  const start = useStore((s) => s.scenario?.start);
  const select = useStore((s) => s.select);
  const sorted = [...tasks].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.priority - b.priority);
  return (
    <section className="tasks">
      <div className="label">TASKS <span className="muted">{tasks.filter((x) => x.status !== "done").length} open · {tasks.filter((x) => x.status === "done").length} done</span></div>
      {sorted.map((task) => {
        const v = task.assignee ? vehicles.find((x) => x.id === task.assignee) : undefined;
        const eta = v?.contact && v.etaS !== undefined && task.type === "deliver" && task.status === "assigned" ? t + v.etaS : undefined;
        const late = eta !== undefined && task.deadline !== undefined && eta > task.deadline;
        return (
          <div key={task.id} className={`task ${task.status}`} title={`Completion: ${task.completion}`}>
            <span className={`prio p${task.priority}`}>P{task.priority}</span>
            <div className="task-body">
              <div className="task-label">{task.label}</div>
              <div className="mono muted task-meta">
                <span className={`t-status ${task.status}`}>{task.status.toUpperCase()}</span>
                {task.assignee && <button className="t-veh" onClick={() => select(task.assignee!)}>{task.assignee}</button>}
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
