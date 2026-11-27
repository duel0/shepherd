export interface SearchBudget { milliseconds: number; maxNodes?: number }
export interface SearchOption { vehicle: string; feasible: boolean; cost: number; vec?: number[] }
export type SearchQuality = "feasible" | "best-within-budget" | "proven-optimal";

/** Greedy feasible incumbent, then bounded exact search. Supports scalar/ranked
 * additive objectives; no commands or world state. Budget covers improvement
 * after incumbent construction. The worker's outer timeout covers the whole job.
 */
export function anytimeAssignment(options: SearchOption[][], unserved: (number | number[])[], budget: SearchBudget) {
  if (options.length !== unserved.length || !Number.isFinite(budget.milliseconds) || budget.milliseconds < 0
    || (budget.maxNodes !== undefined && (!Number.isInteger(budget.maxNodes) || budget.maxNodes < 0))) throw new Error("Invalid search budget or dimensions");
  const start = performance.now();
  const penalties = unserved.map((value) => typeof value === "number" ? [value] : value);
  const dim = penalties[0]?.length ?? 1;
  const vector = (o: SearchOption) => o.vec ?? [o.cost];
  if (dim < 1 || penalties.some((v) => v.length !== dim || v.some((x) => !Number.isFinite(x)))
    || options.some((os) => os.some((o) => o.feasible && (vector(o).length !== dim || vector(o).some((x) => !Number.isFinite(x)))))) throw new Error("Invalid search objective");
  const zero = () => new Array(dim).fill(0) as number[];
  const plus = (a: number[], b: number[]) => a.map((value, k) => value + b[k]);
  const less = (a: number[], b: number[]) => {
    for (let k = 0; k < dim; k++) if (a[k] !== b[k]) return a[k] < b[k];
    return false;
  };
  const n = options.length;
  let choice = new Array(n).fill(-1) as number[];
  let best = zero();
  const used = new Set<string>();
  const urgency = [...options.keys()].sort((a, b) => less(penalties[a], penalties[b]) ? 1 : less(penalties[b], penalties[a]) ? -1 : a - b);
  for (const i of urgency) {
    let picked = -1, score = penalties[i];
    options[i].forEach((o, j) => {
      if (o.feasible && !used.has(o.vehicle) && less(vector(o), score)) { picked = j; score = vector(o); }
    });
    choice[i] = picked;
    if (picked >= 0) used.add(options[i][picked].vehicle);
    best = plus(best, score);
  }
  const firstFeasibleMs = performance.now() - start;
  const deadline = performance.now() + budget.milliseconds;
  let nodes = 0, plans = 1, cut = false;
  const finish = () => ({
    choice, cost: best[best.length - 1] ?? 0, costVec: best, nodes, plans,
    quality: (cut ? nodes ? "best-within-budget" : "feasible" : "proven-optimal") as SearchQuality,
    firstFeasibleMs, searchMs: performance.now() - start,
  });
  if (!n) return finish();
  if (budget.milliseconds === 0 || budget.maxNodes === 0) { cut = true; return finish(); }
  const sorted = options.map((os) => os.map((o, j) => ({ o, j })).filter(({ o }) => o.feasible)
    .sort((a, b) => less(vector(a.o), vector(b.o)) ? -1 : less(vector(b.o), vector(a.o)) ? 1 : a.j - b.j));
  const order = [...options.keys()].sort((a, b) => sorted[a].length - sorted[b].length || urgency.indexOf(a) - urgency.indexOf(b));
  const suffix: number[][] = new Array(n + 1); suffix[n] = zero();
  for (let k = n - 1; k >= 0; k--) {
    const i = order[k], first = sorted[i][0];
    const lower = first && less(vector(first.o), penalties[i]) ? vector(first.o) : penalties[i];
    suffix[k] = plus(suffix[k + 1], lower);
  }
  const current = new Array(n).fill(-1) as number[];
  used.clear();
  const visit = (k: number, score: number[]) => {
    if (cut) return;
    if (nodes >= (budget.maxNodes ?? Infinity) || performance.now() >= deadline) { cut = true; return; }
    nodes++;
    if (!less(plus(score, suffix[k]), best)) return;
    if (k === n) { best = score; choice = [...current]; plans++; return; }
    const i = order[k];
    for (const { o, j } of sorted[i]) {
      if (used.has(o.vehicle)) continue;
      used.add(o.vehicle); current[i] = j;
      visit(k + 1, plus(score, vector(o)));
      used.delete(o.vehicle);
      if (cut) return;
    }
    current[i] = -1;
    visit(k + 1, plus(score, penalties[i]));
  };
  visit(0, zero());
  return finish();
}
