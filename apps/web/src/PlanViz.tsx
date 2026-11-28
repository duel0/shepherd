// Visual explanations for a re-allocation: who hands what to whom, what each vehicle will
// do over the next hour (timeline), and why the chosen vehicle beat the others (cost bars).
import type { Alternative, Change, CostPart, Phase } from "@shepherd/shared";
import { useStore } from "./store";
import { simDate, zuluHm } from "./time";

// Categorical palette, validated for the dark panel (#111517): lightness band, CVD and contrast pass.
export const VIZ = { yellow: "#c98500", blue: "#3987e5", orange: "#d95926", violet: "#9085e9" };

const PART_COLOR: Record<string, string> = {
  "Travel time": VIZ.yellow,
  "Time to station": VIZ.yellow,
  "Lateness": VIZ.orange,
  "Drops another task": VIZ.violet,
  "Low battery margin": VIZ.blue,
  "Short time on station": VIZ.blue,
};
const partColor = (l: string) => PART_COLOR[l] ?? "#6b7378";

const PHASE_COLOR: Record<Phase["kind"], string> = {
  drive: VIZ.yellow, fly: VIZ.yellow, load: VIZ.blue, unload: VIZ.blue, orbit: VIZ.violet, scan: VIZ.violet, wait: "transparent",
};

const mins = (s: number) => `${Math.round(s / 60)} min`;

/** "ROVER-3 ─✕─ 600 kg ammo ─▶ ROVER-6" */
export function Handoff({ changes }: { changes: Change[] }) {
  const select = useStore((s) => s.select);
  const h = changes.find((c) => c.handoff)?.handoff;
  if (!h) return null;
  return (
    <div className="handoff mono">
      <button className="ho-veh from" onClick={() => select(h.from)}>{h.from}</button>
      <span className="ho-line drop" />
      <span className="ho-cargo">{h.what}</span>
      <span className="ho-line give" />
      <button className="ho-veh to" onClick={() => select(h.to)}>{h.to}</button>
    </div>
  );
}

/** Gantt of the next hour for every vehicle in this solution, with the task deadline. */
export function Timeline({ changes, createdT }: { changes: Change[]; createdT: number }) {
  const start = useStore((s) => s.scenario?.start);
  const t = useStore((s) => s.t);
  const setHover = useStore((s) => s.setHoverChange);
  const rows = changes.filter((c) => c.timeline?.length);
  if (!rows.length) return null;
  const deadline = rows.find((c) => c.deadlineS !== undefined)?.deadlineS;
  const end = Math.max(...rows.flatMap((c) => c.timeline!.map((p) => p.endS)), deadline ?? 0) * 1.04;
  const step = [900, 1800, 3600, 7200].find((s) => end / s <= 3) ?? 7200; // at most ~4 labels
  const span = Math.max(1800, Math.ceil(end / step) * step);
  const x = (s: number) => `${Math.max(0, Math.min(100, (s / span) * 100))}%`;
  const now = t - createdT;
  const ticks = [...Array(Math.floor(span / step)).keys()].map((i) => i * step);
  return (
    <div className="timeline">
      <div className="tl-axis mono">
        {ticks.map((s) => (
          <span key={s} style={{ left: x(s) }}>{start ? zuluHm(simDate(start, createdT + s)) : `+${mins(s)}`}</span>
        ))}
      </div>
      {rows.map((c) => (
        <div key={c.id} className="tl-row" onMouseEnter={() => setHover(c.id)} onMouseLeave={() => setHover(null)}>
          <span className="tl-veh mono">{c.vehicle}</span>
          <div className="tl-track">
            {c.timeline!.map((p, i) => (
              <div
                key={i}
                className={`tl-seg ${p.kind}`}
                style={{ left: x(p.startS), width: `calc(${x(p.endS)} - ${x(p.startS)} - 2px)`, background: PHASE_COLOR[p.kind] }}
                title={`${c.vehicle} · ${p.label} · ${start ? `${zuluHm(simDate(start, createdT + p.startS))}–${zuluHm(simDate(start, createdT + p.endS))}` : ""} (${mins(p.endS - p.startS)})`}
              >
                {(p.endS - p.startS) / span > 0.16 && <span>{p.label}</span>}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="tl-overlay">
        {deadline !== undefined && deadline <= span && (
          <div className="tl-deadline" style={{ left: x(deadline) }} title="Due time"><span className="mono">DUE</span></div>
        )}
        {now > 0 && now < span && <div className="tl-now" style={{ left: x(now) }} />}
      </div>
    </div>
  );
}

/** Stacked cost bars: chosen vehicle vs every feasible alternative; infeasible ones with the reason. */
export function Compare({ c, onUse }: { c: Change; onUse?: (vehicle: string) => void }) {
  const setHoverAlt = useStore((s) => s.setHoverAlt);
  if (c.cost === undefined || !c.breakdown) return null;
  type Row = { vehicle: string; cost: number; breakdown: CostPart[]; chosen: boolean; value: string; alt?: Alternative };
  const feasible: Row[] = [
    { vehicle: c.vehicle, cost: c.cost, breakdown: c.breakdown, chosen: true, value: c.etaS !== undefined ? `ETA ${mins(c.etaS)}` : "" },
    ...c.alternatives.filter((a) => a.feasible && a.cost !== undefined).map((a) => ({
      vehicle: a.vehicle, cost: a.cost!, breakdown: a.breakdown ?? [], chosen: false, value: a.etaS !== undefined ? `ETA ${mins(a.etaS)}` : a.value, alt: a,
    })),
  ].sort((a, b) => a.cost - b.cost);
  const out = c.alternatives.filter((a) => !a.feasible);
  const max = Math.max(...feasible.map((r) => r.cost), 1);
  const labels = [...new Set(feasible.flatMap((r) => r.breakdown.map((b) => b.label)))];
  return (
    <div className="compare">
      <div className="cmp-head mono" title="Plan cost is a score for the whole plan: travel time, lateness, tasks dropped and battery risk added up. Lower is better."><span>WHO COULD DO IT · PLAN COST (lower is better)</span></div>
      {labels.length > 1 && (
        <div className="cmp-legend mono">
          {labels.map((l) => <span key={l}><i style={{ background: partColor(l) }} />{l}</span>)}
        </div>
      )}
      {feasible.map((r) => (
        <div
          key={r.vehicle}
          className={`cmp-row ${r.chosen ? "chosen" : ""}`}
          onMouseEnter={() => !r.chosen && setHoverAlt({ changeId: c.id, vehicle: r.vehicle })}
          onMouseLeave={() => setHoverAlt(null)}
        >
          <span className="cmp-veh mono">{r.chosen ? "▶ " : ""}{r.vehicle}</span>
          <div className="cmp-bar" title={`${r.vehicle}: ${r.breakdown.map((b) => `${b.label} ${Math.round(b.value)}`).join(" + ")} = ${Math.round(r.cost)}`}>
            {r.breakdown.map((b) => (
              <i key={b.label} style={{ width: `${(b.value / max) * 100}%`, background: partColor(b.label) }} />
            ))}
          </div>
          <span className="cmp-val mono">{Math.round(r.cost)}</span>
          <span className="cmp-eta mono muted">{r.value}</span>
          {r.alt?.whatIf && <span className="cmp-whatif">If chosen: {r.alt.whatIf}</span>}
          {!r.chosen && onUse && (c.kind === "assign" || c.kind === "relay")
            ? <button className="btn small" onClick={() => onUse(r.vehicle)} title="Approve with this vehicle instead">USE</button>
            : <span />}
        </div>
      ))}
      {out.length > 0 && (
        <div className="cmp-out">
          {out.map((a) => (
            <div key={a.vehicle} className="cmp-row out"><span className="cmp-veh mono">{a.vehicle}</span><span className="muted">✕ {a.note}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}
