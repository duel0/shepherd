/** Independent reference and reporting helpers. No simulation state or commands. */
export interface AssignmentOption { vehicle: string; feasible: boolean; cost: number; vec?: number[]; etaS?: number }
export interface AssignmentResult { choice: number[]; score: number[]; leaves: number }

/** Exhaustive enumeration for tiny cases: no production ordering, bounds or comparator. */
export function exhaustiveReference(options: AssignmentOption[][], unserved: number[][]): AssignmentResult {
  if (options.length !== unserved.length || options.length > 7) throw new Error("Reference is limited to seven matching needs");
  const dim = unserved[0]?.length ?? 1;
  if (unserved.some((v) => v.length !== dim || v.some((n) => !Number.isFinite(n)))
    || options.some((os) => os.some((o) => o.feasible && ((o.vec ?? [o.cost]).length !== dim || (o.vec ?? [o.cost]).some((n) => !Number.isFinite(n)))))) throw new Error("Invalid reference score vector");
  let leaves = 0;
  let best: number[] | undefined;
  let winner = new Array(options.length).fill(-1);
  const choice = [...winner];
  const visit = (i: number, vehicles: string[], score: number[]) => {
    if (i === options.length) {
      if (++leaves > 1_000_000) throw new Error("Reference enumeration limit exceeded");
      const difference = best ? score.findIndex((v, k) => v !== best![k]) : -1;
      if (!best || (difference >= 0 && score[difference] < best[difference])) { best = score; winner = [...choice]; }
      return;
    }
    choice[i] = -1;
    visit(i + 1, vehicles, score.map((n, k) => n + unserved[i][k]));
    for (let j = 0; j < options[i].length; j++) {
      const option = options[i][j];
      if (!option.feasible || vehicles.includes(option.vehicle)) continue;
      choice[i] = j;
      const vector = option.vec ?? [option.cost];
      visit(i + 1, [...vehicles, option.vehicle], score.map((n, k) => n + vector[k]));
    }
  };
  visit(0, [], new Array(dim).fill(0));
  return { choice: winner, score: best ?? [0], leaves };
}

/** Recompute a returned choice rather than trusting a solver's claimed objective. */
export function scoreAssignment(options: AssignmentOption[][], unserved: number[][], choice: number[]): number[] {
  if (choice.length !== options.length) throw new Error("Incomplete assignment");
  const used = new Set<string>();
  const score = new Array(unserved[0]?.length ?? 1).fill(0);
  choice.forEach((j, i) => {
    let vector = unserved[i];
    if (!Number.isInteger(j) || j < -1) throw new Error("Invalid choice index");
    if (j >= 0) {
      const option = options[i][j];
      if (!option?.feasible || used.has(option.vehicle)) throw new Error("Infeasible assignment or duplicate vehicle");
      used.add(option.vehicle);
      vector = option.vec ?? [option.cost];
    }
    if (!vector || vector.length !== score.length || vector.some((n) => !Number.isFinite(n))) throw new Error("Invalid assignment score");
    vector.forEach((value, k) => score[k] += value);
  });
  return score;
}

export interface ScenarioMetrics {
  scenario: string; set: string; strategy: string; authority: string;
  deliveriesDone: number; deliveriesTotal: number;
  deadlinesMet: number; deadlinesMissed: number;
  primaryMet: number; primaryMissed: number; valueDelivered: number;
  energyUsed: number; reassignments: number; strandedVehicles: number; plans: number; computeMs: number;
}

export function validateMetrics(m: ScenarioMetrics): void {
  for (const key of ["deliveriesDone", "deliveriesTotal", "deadlinesMet", "deadlinesMissed", "primaryMet", "primaryMissed", "valueDelivered", "energyUsed", "reassignments", "strandedVehicles", "plans", "computeMs"] as const) {
    if (!Number.isFinite(m[key]) || m[key] < 0) throw new Error(`Invalid ${key} in ${m.scenario}/${m.strategy}`);
  }
  if (m.deliveriesDone > m.deliveriesTotal || m.deadlinesMet + m.deadlinesMissed > m.deliveriesTotal
    || m.primaryMet + m.primaryMissed > m.deliveriesTotal) throw new Error(`Inconsistent counts in ${m.scenario}/${m.strategy}`);
}

/** Compute time varies; repeated outcome metrics must not. */
export function sameOutcome(a: ScenarioMetrics, b: ScenarioMetrics): boolean {
  const { computeMs: _a, ...left } = a;
  const { computeMs: _b, ...right } = b;
  return Object.keys(left).every((key) => left[key as keyof typeof left] === right[key as keyof typeof right]);
}

export const median = (values: number[]) => {
  if (!values.length || values.some((v) => !Number.isFinite(v))) throw new Error("Median requires finite samples");
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function markdownTable(headers: string[], rows: (string | number)[][]): string {
  const escape = (value: string | number) => String(value).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
  return [headers, headers.map(() => "---"), ...rows].map((row) => `| ${row.map(escape).join(" | ")} |`).join("\n");
}
