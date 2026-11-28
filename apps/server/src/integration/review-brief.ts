import type { MonitorState, Task } from "@shepherd/shared";
import type { ReviewEntry } from "./after-action";

export interface ReviewBrief {
  overview: string;
  findings: { text: string; evidence: number[]; recommendation: string }[];
  limits: string[];
}

/** Evidence-based debrief; does not infer operator fault or counterfactual outcomes. */
export function buildReviewBrief(input: { t: number; entries: ReviewEntry[]; tasks: Task[]; monitor: MonitorState;
  retention: { droppedEntries: number; droppedProposals: number } }): ReviewBrief {
  const deliveries = input.tasks.filter((t) => t.type === "deliver");
  const done = deliveries.filter((t) => t.status === "done");
  const findings: ReviewBrief["findings"] = [];
  const ids = (predicate: (entry: ReviewEntry) => boolean) => input.entries.filter(predicate).slice(-4).map((e) => e.id);
  const missed = deliveries.filter((t) => t.deadline !== undefined &&
    (t.status === "done" ? t.doneT !== undefined && t.doneT > t.deadline : input.t > t.deadline));
  if (missed.length) findings.push({ text: `${missed.length} deliveries are late or remain incomplete after their deadline.`,
    evidence: ids((e) => e.kind === "task" && missed.some((t) => t.id === e.taskId)),
    recommendation: "Review request time, available capacity and decision timing before attributing a cause." });
  const failures = input.entries.filter((e) => e.kind === "execution" && /: failed$/.test(e.title));
  const rejected = input.entries.filter((e) => e.orderState === "rejected");
  if (failures.length || rejected.length) findings.push({ text: `${failures.length} failed execution updates and ${rejected.length} rejected group-order reports were retained.`,
    evidence: [...failures, ...rejected].slice(-4).map((e) => e.id),
    recommendation: "Check the recorded reason and current vehicle state before issuing a replacement order." });
  const open = input.monitor.anomalies.filter((a) => a.state !== "resolved");
  if (open.length) findings.push({ text: `${open.length} alerts remain unresolved, including ${open.filter((a) => a.severity === "crit").length} critical.`,
    evidence: ids((e) => e.kind === "event" && open.some((a) => a.vehicle === e.vehicle)),
    recommendation: "Review unresolved alerts; acknowledgement does not establish recovery." });
  if (!findings.length) findings.push({ text: "No late-delivery or unresolved-alert finding in the retained observations.", evidence: [],
    recommendation: "Review the timeline for decision quality; this summary is not proof that every action was correct." });
  const limits = ["Based on received reports. Missing telemetry cannot establish task completion.",
    "Findings identify review points, not proven operator mistakes or causal explanations."];
  if (input.retention.droppedEntries || input.retention.droppedProposals) limits.push(`Partial history: ${input.retention.droppedEntries} records and ${input.retention.droppedProposals} proposals were dropped.`);
  return { overview: `${done.length}/${deliveries.length} observed deliveries completed at mission second ${Math.floor(input.t)}.`, findings, limits };
}
