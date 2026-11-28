// Mission scoreboard (top of the TASKS tab): how the night is going, computed in the browser from data already in
// the store. Deliveries done / on time / late, how fast SHEPHERD re-plans, who made the decisions, and how long
// robots were out of contact (robot-minutes, summed). Values are plain text; a small status mark carries the state, never colour alone.
import { useStore } from "./store";
import type { MonitorState, Proposal, Task } from "@shepherd/shared";
import { decisionCounts } from "./decisionCounts";

const min = (s: number) => Math.round(s / 60);

export function Scoreboard({ review }: { review?: { tasks: Task[]; proposals: Proposal[]; monitor: MonitorState; t: number; summary?: { operatorGroupOrders?: number } } } = {}) {
  const plan = useStore((s) => s.plan);
  const monitor = useStore((s) => s.monitor);
  const liveT = useStore((s) => s.t);
  const t = review?.t ?? liveT;
  const tasks = (review?.tasks ?? plan?.tasks ?? []).filter((x) => x.type === "deliver");
  const done = tasks.filter((x) => x.status === "done");
  const onTime = done.filter((x) => x.deadline === undefined || (x.doneT ?? Infinity) <= x.deadline);
  const late = done.length - onTime.length;
  const overdue = tasks.filter((x) => x.status !== "done" && x.deadline !== undefined && t > x.deadline).length;

  const proposals = review?.proposals ?? plan?.proposals ?? [];
  const avgMs = proposals.length ? proposals.reduce((a, p) => a + p.solveMs, 0) / proposals.length : 0;
  const groupOrders = review ? review.summary?.operatorGroupOrders ?? 0 : (plan?.groupOrders?.confirmed ?? 0) + (plan?.groupOrders?.rejected ?? 0);
  const { total, byOperator, byShepherd } = decisionCounts(proposals, groupOrders);

  const lost = (review?.monitor.anomalies ?? monitor?.anomalies ?? []).filter((a) => a.kind === "telemetry");
  const lostS = lost.reduce((a, x) => a + Math.max(0, (x.resolvedT ?? t) - x.openedT), 0);
  const stillLost = lost.filter((x) => x.resolvedT === undefined).length;

  const tiles: { label: string; value: string; sub: string; state?: "ok" | "warn" | "crit" }[] = [
    {
      label: "DELIVERIES", value: `${done.length}/${tasks.length}`,
      sub: `${onTime.length} on time · ${late} late${overdue ? ` · ${overdue} overdue` : ""}`,
      state: late || overdue ? "crit" : done.length ? "ok" : undefined,
    },
    { label: "RE-PLAN TIME", value: proposals.length ? `${avgMs < 10 ? avgMs.toFixed(1) : Math.round(avgMs)} ms` : "–", sub: `average over ${proposals.length} plan${proposals.length === 1 ? "" : "s"}` },
    { label: "DECISIONS", value: `${total}`, sub: `${byOperator} by you · ${byShepherd} by SHEPHERD` },
    {
      label: "NO CONTACT", value: `${min(lostS)} min`, sub: stillLost ? `vehicle-minutes · ${stillLost} still without contact` : `vehicle-minutes · ${lost.length} time${lost.length === 1 ? "" : "s"}, all back in contact`,
      state: stillLost ? "warn" : undefined,
    },
  ];
  return (
    <div className="scoreboard" aria-label="Mission scoreboard">
      {tiles.map((x) => (
        <div key={x.label} className="sb-tile" title={x.sub}>
          <span className="sb-label mono">{x.state && <i className={`sb-mark ${x.state}`} aria-hidden />}{x.label}</span>
          <b className="sb-value mono">{x.value}</b>
          <span className="sb-sub">{x.sub}</span>
        </div>
      ))}
    </div>
  );
}
