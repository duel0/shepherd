// The plain-language view of a problem: headline, what happened, what SHEPHERD suggests
// (numbered steps), and the result. Written for someone with no military background.
import { useState } from "react";
import type { Change, Issue, Proposal } from "@shepherd/shared";
import { useStore } from "./store";
import { localHms, simDate } from "./time";

const TYPE_WORD: Record<string, string> = {
  "ugv.tracked": "ground robot",
  "uav.vtol": "drone",
  "uav.multirotor": "drone",
  "usv.surface": "robot boat",
};

const ICON: Record<Issue["kind"], string> = { energy: "🔋", comms: "📡", task: "📦", recovery: "🔧" };

/** A vehicle name with what it is, e.g. "ROVER-5 · ground robot". */
export function VehicleChip({ id }: { id: string }) {
  const type = useStore((s) => s.vehicles.find((v) => v.id === id)?.type);
  const select = useStore((s) => s.select);
  return (
    <button className="vchip" onClick={() => select(id)} title="Show this vehicle">
      <b>{id}</b>{type && <span>{TYPE_WORD[type] ?? type}</span>}
    </button>
  );
}

/** One short line per step, e.g. "Go back to base", "Take 600 kg ammo to 2nd Coy". */
function shortAction(c: Change | undefined, tasks: { id: string; to?: string; cargo?: { kind: string; kg: number } }[], siteName: (id?: string) => string): string {
  if (!c) return "";
  const t = tasks.find((x) => x.id === c.task);
  switch (c.kind) {
    case "rtb": return "Go back to base";
    case "assign": return t?.cargo ? `Take ${t.cargo.kg} kg ${t.cargo.kind} to ${siteName(t.to)}` : c.title.replace(`${c.vehicle} `, "");
    case "relay": return c.verifies?.length ? `Relay radio for ${c.verifies.join(", ")}` : "Relay radio";
    case "recon": return "Scout the route";
    case "search": return "Search the area";
    case "recovery": return "Send the recovery crew";
    default: return c.title;
  }
}

/** A problem at a glance: headline and one short line per step; the explanation opens on demand ("WHY"). */
export function StoryView({ issue, p }: { issue: Issue; p: Proposal }) {
  const s = issue.story!;
  const setHover = useStore((st) => st.setHoverChange);
  const tasks = useStore((st) => st.plan?.tasks ?? []);
  const sites = useStore((st) => st.sites);
  const start = useStore((st) => st.scenario?.start);
  const select = useStore((st) => st.select);
  const [why, setWhy] = useState(false);
  const siteName = (id?: string) => sites.find((x) => x.id === id)?.name ?? id ?? "";
  const change = (id?: string) => p.changes.find((c) => c.id === id);
  const at = (c?: Change) => (c?.etaS !== undefined && start ? localHms(simDate(start, p.createdT + c.etaS)).slice(0, 5) : "");
  return (
    <div className="story">
      <div className="st-head">
        <span className="st-icon" aria-hidden>{ICON[issue.kind]}</span>
        <h3>{s.headline}</h3>
      </div>
      {s.steps.length > 0 && (
        <ul className="st-acts">
          {s.steps.map((x, i) => {
            const c = change(x.changeId);
            return (
              <li key={i} onMouseEnter={() => x.changeId && setHover(x.changeId)} onMouseLeave={() => setHover(issue.changeIds.join("|"))}>
                <button className="st-veh mono" onClick={() => select(x.vehicle)} title="Show this vehicle">{x.vehicle}</button>
                <span className="st-arrow" aria-hidden>→</span>
                <span className="st-do">{shortAction(c, tasks, siteName) || x.text}</span>
                {at(c) && <span className="st-eta mono">{at(c)}</span>}
              </li>
            );
          })}
        </ul>
      )}
      <button className="st-why mono" onClick={() => setWhy(!why)} aria-expanded={why}>{why ? "▾" : "▸"} WHY</button>
      {why && (
        <div className="st-more">
          <p className="st-what">{s.what}</p>
          {s.steps.length > 0 && (
            <ol className="st-steps">
              {s.steps.map((x, i) => (
                <li key={i}>
                  <span className="st-num mono">{i + 1}</span>
                  <span><VehicleChip id={x.vehicle} /> {x.text}.</span>
                </li>
              ))}
            </ol>
          )}
          <div className={`st-result ${s.tone}`}>
            <span aria-hidden>{s.tone === "ok" ? "✓" : "⚠"}</span>
            <span><b>{s.steps.length ? "Result: " : ""}</b>{s.result}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Key words, for the "?" in the plan header. */
export const GLOSSARY: [string, string][] = [
  ["Base (FSP)", "Forward Support Point: where vehicles load supplies, recharge and get repaired."],
  ["ROVER", "Ground robot (UGV) that carries supplies by road."],
  ["HAWK", "Scout drone (UAV): watches roads, can also pass radio messages."],
  ["RELAY", "Drone that circles high up to pass radio messages to vehicles out of radio range."],
  ["SKIFF", "Robot boat (USV) patrolling the river."],
  ["Jamming", "The enemy blasts radio noise so our vehicles can't talk to base or use GPS."],
  ["Company / Platoon", "Army units (about 100 / 30 soldiers) waiting for supplies."],
  ["P1 … P4", "Priority: P1 is life-or-death urgent, P4 can wait."],
  ["Approve", "You decide. Under ASK ALL nothing moves until you say yes."],
  ["No contact", "No report from the vehicle. The map shows its last known position (LKP)."],
  ["FMC / PMC / NMC", "Fully / Partially / Not Mission Capable."],
];

// ---------------------------------------------------------------- after the decision

export type Phase = "pending" | "underway" | "done" | "declined" | "hidden";

/** Where a problem stands: waiting for you, being carried out, finished, or declined. */
export function phaseOf(p: Proposal, issue: Issue): Phase {
  const cs = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)).filter(Boolean) as Change[];
  if (cs.some((c) => c.status === "pending")) return "pending";
  const approved = cs.filter((c) => c.status === "approved");
  if (approved.length) return approved.some((c) => !c.progress || c.progress.state === "underway" || c.progress.state === "unknown") ? "underway" : "done";
  if (cs.some((c) => c.status === "rejected" || c.status === "overridden")) return "declined";
  return "hidden";
}

const STEP_ICON: Record<string, string> = { underway: "⏳", done: "✓", failed: "✕", unknown: "?" };

/** A decided problem: what you decided, and how each step is going. Expand to re-read the full story. */
export function DecidedIssue({ p, issue, phase }: { p: Proposal; issue: Issue; phase: Phase }) {
  const [open, setOpen] = useState(false);
  const start = useStore((s) => s.scenario?.start);
  const vehicles = useStore((s) => s.vehicles);
  const showOnMap = useStore((s) => s.showOnMap);
  const setHover = useStore((s) => s.setHoverChange);
  const s = issue.story;
  const cs = issue.changeIds.map((id) => p.changes.find((c) => c.id === id)).filter(Boolean) as Change[];
  const decidedT = Math.max(...cs.map((c) => c.decidedT ?? 0));
  const at = (t: number) => (start ? localHms(simDate(start, t)).slice(0, 5) : "");
  const failed = cs.some((c) => c.progress?.state === "failed");
  const badge = phase === "underway" ? "IN PROGRESS" : phase === "declined" ? "YOU SAID NO" : failed ? "PARTLY DONE" : "DONE";
  const auto = !!issue.autoBy || cs.some((c) => c.decidedBy === "shepherd");
  const steps = s?.steps.length ? s.steps : cs.map((c) => ({ vehicle: c.vehicle, text: c.title, changeId: c.id }));
  return (
    <div className={`decided ${phase} ${failed ? "has-failed" : ""}`} onMouseEnter={() => phase === "underway" && setHover(issue.changeIds.join("|"))} onMouseLeave={() => setHover(null)}>
      <button className="dc-head" onClick={() => setOpen(!open)}>
        <span className="dc-icon" aria-hidden>{ICON[issue.kind]}</span>
        <span className="dc-title">{s?.headline ?? issue.problem}</span>
        <span className={`dc-badge mono ${phase} ${failed ? "failed" : ""}`}>{badge}</span>
      </button>
      <div className="dc-meta mono muted">
        {auto && <span className="auto-badge">AUTO</span>}
        {phase === "declined" ? "you said no" : auto ? `SHEPHERD acted (${issue.autoBy === "auto" ? "auto + report" : "routine"})` : "you approved"} at {at(decidedT)} · {p.label} {open ? "" : "· ▸ more"}
      </div>
      {phase !== "declined" && (
        <ul className="dc-steps">
          {steps.map((x, i) => {
            const c = cs.find((y) => y.id === x.changeId);
            if (!c || c.status !== "approved") return null;
            const pr = c.progress;
            const v = vehicles.find((y) => y.id === c.vehicle);
            const eta = pr?.state === "underway" && v?.etaS !== undefined && v.etaS > 0 && v.contact ? ` · ${Math.max(1, Math.round(v.etaS / 60))} min to go` : "";
            return (
              <li key={i} className={pr?.state ?? ""}>
                <span className="dc-st" aria-hidden>{STEP_ICON[pr?.state ?? "underway"]}</span>
                <span><VehicleChip id={x.vehicle} /> {pr ? `${pr.text}${eta}` : x.text}</span>
              </li>
            );
          })}
        </ul>
      )}
      {open && s && (
        <div className="dc-story">
          <div><span className="st-label mono">WHAT HAPPENED</span><p>{s.what}</p></div>
          <div><span className="st-label mono">THE PLAN</span>
            <ol>{s.steps.map((x, i) => <li key={i}><b className="mono">{x.vehicle}</b> {x.text.replace(/ \(in [^)]*\)/g, "")}.</li>)}</ol>
          </div>
          {/* "(in 56 min)" was relative to the decision: drop it when re-reading later */}
          <div><span className="st-label mono">EXPECTED</span><p>{s.result.replace(/ \(in [^)]*\)/g, "")}</p></div>
          {s.focus.length > 0 && (
            <button className="link-btn mono" onClick={() => { showOnMap(s.focus); setHover(issue.changeIds.join("|")); }}>◎ MAP</button>
          )}
        </div>
      )}
    </div>
  );
}
