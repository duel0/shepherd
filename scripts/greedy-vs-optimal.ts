// The same situation planned twice, once by the greedy baseline and once by SHEPHERD (exact, ranked objective),
// with the real road network, vehicles and planner. Writes the routes and outcomes as JSON for the slides.
// Run: npx tsx scripts/greedy-vs-optimal.ts [out.json]
import { writeFileSync } from "node:fs";
import { World, baseScenario } from "../apps/server/test/harness";

const T0 = 600; // 03:00, before the scripted 03:10 events
const SCARCE = { vehicle: "ROVER-5", energy: Number(process.env.E ?? 0.3) };
const REQS = [
  { to: process.env.P1 ?? "PLT3-2", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "medical" },
  { to: process.env.P2 ?? "COY2", priority: 2, cargo: { kind: "ammo", kg: 400 }, label: "ammo" },
];

function run(strategy: "greedy" | "optimal") {
  const w = new World({ ...baseScenario(), script: [] }); // no scripted 03:10 events: only these two requests
  w.until(T0 - 5);
  w.v(SCARCE.vehicle).state.energy = SCARCE.energy; // a partly charged spare (not a fault: just less charge)
  w.planner.strategy = strategy;
  for (const r of REQS) w.sim.inject({ kind: "request", ...r });
  // both requests arrive together: advance without planning, then plan once over both
  w.sim.seek(T0 + 5); w.sim.triggers = [];
  const before = w.planner.proposals.length;
  w.planner.run(["two requests"]);
  const p = w.planner.proposals.slice(before).at(-1)!;
  const tasks = [...w.sim.tasks.values()].filter((t) => t.createdT >= T0 - 5 && t.type === "deliver");
  const steps = p.changes.filter((c) => c.kind === "assign").map((c) => ({
    vehicle: c.vehicle, task: c.task, etaS: c.etaS, deadlineS: c.deadlineS, path: (c.path ?? []).map((q) => [q[0], q[1]]),
    to: tasks.find((t) => t.id === c.task)?.to, cargo: tasks.find((t) => t.id === c.task)?.cargo,
  }));
  const served = new Set(steps.map((s) => s.task));
  // let it play out: approve and see what actually happens
  w.planner.approveAll(p.id);
  w.operator = (q, h) => h.planner.approveAll(q.id);
  w.until(T0 + 6 * 3600);
  const result = tasks.map((t) => {
    const tt = w.sim.tasks.get(t.id)!;
    return { id: t.id, to: t.to, priority: t.priority, cargo: t.cargo, plannedVehicle: steps.find((s) => s.task === t.id)?.vehicle ?? null,
      planned: served.has(t.id), status: tt.status, doneMin: tt.doneT !== undefined ? Math.round((tt.doneT - T0) / 60) : null,
      deadlineMin: t.deadline !== undefined ? Math.round((t.deadline - T0) / 60) : null };
  });
  return { strategy, issues: p.issues.map((i) => i.problem), steps, result, objective: p.search.objective, method: p.search.method,
    solveMs: p.solveMs, alternatives: p.changes.flatMap((c) => c.alternatives.map((a) => ({ for: c.task, vehicle: a.vehicle, feasible: a.feasible, note: a.note }))) };
}

const out = { t0: T0, scarce: SCARCE, requests: REQS, greedy: run("greedy"), optimal: run("optimal") };
for (const k of ["greedy", "optimal"] as const) {
  const r = out[k];
  console.log(k.toUpperCase(), r.steps.map((s) => `${s.vehicle}→${s.task} ETA ${Math.round((s.etaS ?? 0) / 60)}m`).join(", "), "|",
    r.result.map((x) => `${x.id}:${x.status}${x.doneMin !== null ? ` @${x.doneMin}m` : ""} (planned ${x.plannedVehicle})`).join(", "), "| obj", JSON.stringify(r.objective));
}
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out));
