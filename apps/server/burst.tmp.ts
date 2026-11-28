import { World, baseScenario, rng } from "./test/harness";
const T0 = 600;
const sites = ["COY1", "COY2", "COY3", "PLT2-1", "PLT3-2"];
const out: { seed: number; dd: number; dv: number; dc: number; n: number; vehicles: number; text: string }[] = [];
for (let seed = 1; seed <= 400; seed++) {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const w = new World({ ...baseScenario(), script: [] }); w.checks = [];
  w.until(T0 - 5);
  const injects: string[] = [];
  const k = 2 + Math.floor(r() * 3);
  for (let i = 0; i < k; i++) {
    const to = pick(sites), pr = pick([1, 1, 2, 2, 3]), kind = pick(["medical", "ammo", "water", "batteries"]), kg = pick([80, 150, 300, 500]);
    w.sim.inject({ kind: "request", to, priority: pr, cargo: { kind, kg }, label: kind }); injects.push(`P${pr} ${kg}kg ${kind}→${to}`);
  }
  if (r() < 0.5) { const v = pick(["ROVER-1", "ROVER-2", "ROVER-3", "ROVER-4", "ROVER-5", "ROVER-6"]); const e = 0.1 + r() * 0.4; w.v(v).state.energy = e; injects.push(`${v} at ${Math.round(e * 100)}%`); }
  w.sim.seek(T0 + 5); w.sim.triggers = [];
  const before = w.planner.proposals.length;
  w.planner.run(["burst"]);
  const p = w.planner.proposals.slice(before).at(-1);
  if (!p?.search.objective || !p.search.greedyObjective) continue;
  const o = p.search.objective, g = p.search.greedyObjective;
  const vehicles = new Set(p.changes.map((c) => c.vehicle)).size;
  out.push({ seed, dd: g.deadlinesMissed - o.deadlinesMissed, dv: g.valueLost - o.valueLost, dc: g.cost - o.cost, n: k, vehicles, text: injects.join(", ") + " ⇒ " + p.changes.map((c) => `${c.kind}:${c.vehicle}`).join(" ") });
}
out.sort((a, b) => b.dd - a.dd || b.dv - a.dv || b.dc - a.dc);
console.log("cases where greedy is worse:", out.filter((x) => x.dd > 0 || x.dv > 0 || x.dc > 1).length, "of", out.length);
for (const x of out.slice(0, 15)) console.log(`seed ${x.seed}: +${x.dd} deadlines, +${Math.round(x.dv)} value, +${Math.round(x.dc)} cost · ${x.vehicles} vehicles · ${x.text}`);
