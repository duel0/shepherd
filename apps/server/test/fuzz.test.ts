// Random injections at every fleet size: after each inject SHEPHERD must react the way an operator expects, and the
// physics invariants must hold. Each run: 25 random injects (faults, batteries, jamming, requests, weather, road
// damage, river, search) with an operator who approves, rejects or excludes at random.
//  - a new request or search is planned, or reported as impossible ("No vehicle can take…", "No aircraft can…")
//  - a rover with a battery problem on a delivery gets a plan (or is already heading home)
//  - every ground unit out of contact > 2 min has a relay (sent or declined by the operator), one on its way, or a report
//  - no multirotor is planned to fly in wind above its limit; every plan is worked out in < 1.5 s
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ScenarioSchema, type Injection } from "@shepherd/shared";
import { World, rng, invariants } from "./harness";

const SC = (id: string) => ScenarioSchema.parse(JSON.parse(readFileSync(new URL(`../../../data/scenarios/${id}.json`, import.meta.url), "utf8")));

export function fuzz(scen: string, seed: number): string[] {
  const problems: string[] = [];
  const r = rng(seed);
  const sc = SC(scen);
  const w = new World(sc);
  w.checks = [invariants]; // physics invariants at every size
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const ids = w.sim.vehicles.map((v) => v.spec.id);
  const units = sc.sites.filter((s) => s.kind !== "forward_support_point").map((s) => s.id);
  w.operator = (p, h) => { if (r() < 0.3) return; for (const i of p.issues) h.planner.decideIssue(p.id, i.id, r() < 0.85 ? "approve" : "reject", r() < 0.05 ? "exclude-vehicle" : undefined); };
  const log: string[] = [];
  const fail = (msg: string) => problems.push(`[${scen} seed ${seed} t=${Math.round(w.sim.t)}] ${msg}\n    last injects: ${log.slice(-3).join(" | ")}`);
  try {
    for (let k = 0; k < 25; k++) {
      w.for(60 + Math.floor(r() * 150));
      const kind = pick(["battery", "battery", "motor", "radio", "gnss", "sensor", "destroyed", "repair", "jamming", "jamming", "stop-jamming",
        "request", "request", "weather", "clear-weather", "road-condition", "river-current", "search-request"] as const);
      const vehicle = pick(ids);
      let inj: Injection | null = null;
      if (kind === "battery") inj = { kind, vehicle, energy: r() < 0.25 ? 0 : 0.05 + r() * 0.3 };
      else if (kind === "jamming") inj = { kind, center: [25.05 + r() * 0.45, 54.2 + r() * 0.25], radiusM: 2000 + r() * 8000, effects: r() < 0.6 ? ["radio", "gnss"] : ["radio"], name: `fuzz jam ${k}` };
      else if (kind === "stop-jamming") { const z = w.sim.zones.find((x) => x.active); if (z) inj = { kind, zone: z.id }; }
      else if (kind === "request") inj = { kind, to: pick(units), priority: pick([1, 2, 3, 4]), cargo: { kind: pick(["ammo", "water", "medical", "batteries"]), kg: pick([50, 120, 300, 600]) }, label: "fuzz" };
      else if (kind === "weather") inj = r() < 0.5 ? { kind, windKmh: Math.round(r() * 60), windFromDeg: Math.round(r() * 360), rain: pick([0, 1, 2]), fog: r() < 0.3 }
        : { kind, center: [25.05 + r() * 0.45, 54.2 + r() * 0.25], radiusM: 3000 + r() * 10000, windKmh: Math.round(r() * 70), rain: pick([0, 1, 2]), name: `fuzz wx ${k}` };
      else if (kind === "clear-weather") { const c = w.sim.environment.weather.at(-1); if (c) inj = { kind, id: c.id }; }
      else if (kind === "road-condition") { const v = w.sim.vehicles.find((x) => x.mode.kind === "drive"); if (v && v.mode.kind === "drive") inj = { kind, center: v.mode.route.path[Math.floor(v.mode.route.path.length * (0.3 + r() * 0.6))] as [number, number], radiusM: 150 + r() * 400, condition: r() < 0.6 ? "blocked" : "rough", name: `fuzz road ${k}` }; }
      else if (kind === "river-current") inj = { kind, waterway: "merkys", currentKmh: Math.round(r() * 15) };
      else if (kind === "search-request") inj = { kind, center: [25.1 + r() * 0.35, 54.25 + r() * 0.18], radiusM: 500 + r() * 2000, priority: pick([1, 2, 3]), label: "fuzz search" };
      else inj = { kind, vehicle } as Injection;
      if (!inj) continue;
      log.push(`${kind}${"vehicle" in inj ? ` ${inj.vehicle}` : ""}${"to" in inj ? ` →${inj.to} P${inj.priority} ${inj.cargo?.kg}kg ${inj.cargo?.kind}` : ""}`);
      const t0 = w.sim.t;
      const before = new Set(w.sim.tasks.keys());
      w.sim.inject(inj);
      w.for(150); // give SHEPHERD time to notice (debounce) and plan
      const ps = w.planner.proposals;
      const changes = ps.flatMap((p) => p.changes);
      const evs = w.sim.events.filter((e) => e.t >= t0).map((e) => e.text);
      for (const p of ps) if (p.solveMs > 1500) fail(`plan took ${p.solveMs} ms`);
      // new tasks (request / search): proposed, assigned, done, or reported impossible
      for (const id of w.sim.tasks.keys()) if (!before.has(id) && w.sim.tasks.get(id)!.type !== "relay") {
        const t = w.sim.tasks.get(id)!;
        const handled = t.status !== "pending" || changes.some((c) => c.task === id) || evs.some((e) => /No vehicle can take|No feasible|No aircraft can/i.test(e));
        if (!handled) fail(`new ${t.type} task ${id} (${t.label}, P${t.priority}) neither planned nor reported impossible after 150 s`);
      }
      // a ground vehicle with a battery problem on a job: a plan or already going home
      if (kind === "battery" && "vehicle" in inj) {
        const v = w.v(inj.vehicle);
        if (!v.depleted && !v.spec.type.startsWith("uav") && v.state.taskId && w.sim.tasks.get(v.state.taskId)?.type === "deliver" && v.report.contact) {
          const planned = ps.some((p) => p.issues.some((i) => i.key === `energy:${inj.vehicle}` || i.changeIds.some((id) => p.changes.find((c) => c.id === id)?.vehicle === inj.vehicle)));
          if (!planned && v.mode.kind !== "hold" && v.state.status !== "rtb") fail(`${inj.vehicle} battery ${Math.round(v.state.energy * 100)}% on a delivery: no plan`);
        }
      }
      // units out of contact: relay on its way or reported unreachable
      const relayed = new Set(changes.filter((c) => c.kind === "relay" && c.status !== "superseded") /* includes relays the operator declined */.flatMap((c) => c.verifies ?? []));
      const reported = w.sim.events.filter((e) => /No feasible relay|will cover/.test(e.text)).map((e) => e.text);
      for (const v of w.sim.vehicles) if (!v.report.contact && !v.spec.type.startsWith("uav") && !v.depleted && !v.destroyed && v.state.status !== "stranded" && !v.state.faults.includes("radio") && w.sim.t - v.report.lastContact > 120 && w.sim.t - v.report.lastContact < 1800)
        if (!relayed.has(v.spec.id) && !reported.some((t) => new RegExp(`\\b${v.spec.id}\\b(?!-)`).test(t))) fail(`${v.spec.id} out of contact ${Math.round(w.sim.t - v.report.lastContact)} s: no relay, not reported`);
      // wind above the multirotor limit: no multirotor planned to fly
      const gale = w.sim.known.weather.some((c) => !c.center && c.windKmh > 40);
      if (gale) for (const c of ps.flatMap((p) => p.changes).filter((c) => c.status === "pending" && w.v(c.vehicle).spec.type === "uav.multirotor" && c.kind !== "recovery")) fail(`multirotor ${c.vehicle} planned in a ${Math.round(w.sim.known.weather.find((x) => !x.center)!.windKmh)} km/h wind`);
    }
  } catch (e) { fail(`EXCEPTION ${(e as Error).message.slice(0, 300)}`); }

  return [...new Set(problems)];
}

const RUNS: [string, number[]][] = [
  ["lt-brigade45-0310", [1, 2, 3, 4, 5, 6, 7, 8]],
  ["lt-brigade45-0310-x50", [1, 2]],
  ["lt-brigade45-0310-x200", [1]],
];
for (const [scen, seeds] of RUNS) for (const seed of seeds) {
  test(`random injections: SHEPHERD reacts as expected (${scen}, seed ${seed})`, { timeout: 120_000 }, () => {
    const problems = fuzz(scen, seed);
    assert.deepEqual(problems, [], problems.join("\n"));
  });
}
