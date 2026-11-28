import { test } from "node:test";
import assert from "node:assert/strict";
import { haversineM } from "@shepherd/shared";
import { World, at, rng } from "./harness";

test("03:10 storyline: approving every plan ends with deliveries done and everyone home safe", () => {
  const w = new World();
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.until(at("03:09"));
  assert.equal(w.pending().length, 0, "no proposals before the first scripted event");
  w.until(at("03:11"));
  const planB = w.planner.proposals.find((p) => p.issues.some((i) => i.key === "energy:ROVER-3"));
  assert.ok(planB, "the battery fault produces a plan for ROVER-3");
  assert.ok(planB.changes.some((c) => c.vehicle === "ROVER-3" && c.kind === "rtb"), "ROVER-3 is sent home (it can make it)");
  w.until(at("04:40"));
  assert.ok(!w.v("ROVER-3").depleted, "ROVER-3 never runs flat");
  const med = [...w.sim.tasks.values()].find((t) => t.priority === 1);
  assert.ok(med && med.status === "done", `medical request delivered (status ${med?.status})`);
});

test("glitch repro: an ignored RTB plan for a failing UGV is withdrawn before it runs flat, then recovery is proposed", () => {
  const w = new World();
  w.until(at("03:11"));
  assert.ok(w.pending().some((c) => c.vehicle === "ROVER-3" && c.kind === "rtb"));
  // Operator does nothing. ROVER-3 keeps driving and drains.
  let sawRecovery = false;
  w.checks.push((x) => {
    const r3 = x.v("ROVER-3");
    for (const c of x.pending()) if (c.vehicle === "ROVER-3" && c.kind === "rtb") {
      const home = (x.sim.roads.route(r3.state.pos, x.sim.fsp)?.lengthM ?? 0) / 1000 * 0.01;
      assert.ok(r3.state.energy - home > -0.01, `RTB still proposed for ROVER-3 that can't get home (${Math.round(r3.state.energy * 100)}%) at t=${x.sim.t}`);
    }
    if (x.pending().some((c) => c.vehicle === "ROVER-3" && c.kind === "recovery")) sawRecovery = true;
  });
  w.until(at("04:30"));
  assert.ok(sawRecovery, "a recovery step is proposed for ROVER-3");
});

test("approving recovery brings the vehicle back in service and clears the failed pack", () => {
  const w = new World();
  w.until(at("03:11"));
  // Operator ignores everything except a recovery for ROVER-3.
  w.operator = (p, h) => {
    for (const c of p.changes) if (c.status === "pending" && c.kind === "recovery" && c.vehicle === "ROVER-3") h.planner.decide(p.id, c.id, "approve");
  };
  const r3 = w.v("ROVER-3");
  let requestedAt: number | undefined;
  w.checks.push((x) => { if (requestedAt === undefined && r3.recoveryAt !== undefined) requestedAt = x.sim.t; });
  w.until(at("05:00"));
  assert.ok(requestedAt !== undefined, "recovery requested");
  assert.ok(w.sim.events.some((e) => e.vehicle === "ROVER-3" && e.text.startsWith("Recovery crew recharged")), "crew arrived");
  assert.ok(!r3.depleted && r3.recoveryAt === undefined, "back in service");
  assert.ok(!r3.state.faults.includes("battery"), "faulty pack replaced by the crew");
});

test("a vehicle at 0% is off, excluded from plans, and only recovery is offered", () => {
  const w = new World();
  w.until(60);
  w.sim.inject({ kind: "battery", vehicle: "ROVER-1", energy: 0 });
  w.for(30);
  const r1 = w.v("ROVER-1");
  assert.ok(r1.depleted, "0% means off");
  const steps = w.pending().filter((c) => c.vehicle === "ROVER-1");
  assert.deepEqual(steps.map((c) => c.kind), ["recovery"], "the only step involving ROVER-1 is its recovery");
  assert.ok(w.planner.proposals.some((p) => p.issues.some((i) => i.key === "recovery:ROVER-1")));
});

test("a UGV too weak to reach home stops and calls the crew instead of an RTB", () => {
  const w = new World();
  w.until(60);
  // ROVER-2 is far out (24 km from the FSP): 3% can't bring it home.
  w.sim.inject({ kind: "battery", vehicle: "ROVER-2", energy: 0.03 });
  w.for(25);
  const steps = w.pending().filter((c) => c.vehicle === "ROVER-2");
  assert.ok(steps.length > 0, "a plan for ROVER-2");
  assert.ok(steps.every((c) => c.kind !== "rtb"), "no RTB it can't complete");
  assert.ok(steps.some((c) => c.kind === "recovery"), "recovery instead");
});

test("approving a step that has gone stale doesn't execute it", () => {
  const w = new World();
  w.until(at("03:11"));
  const take = w.pending().find((c) => c.kind === "assign")!;
  assert.ok(take, "a takeover step exists");
  const p = w.planner.proposals.find((x) => x.changes.includes(take))!;
  // The chosen vehicle breaks down before the operator clicks.
  w.sim.vehicle(take.vehicle)!.state.faults.push("motor");
  w.sim.vehicle(take.vehicle)!.report = { ...w.sim.vehicle(take.vehicle)!.report, faults: ["motor"] };
  w.planner.decide(p.id, take.id, "approve");
  assert.notEqual(take.status, "approved");
  assert.notEqual(w.sim.tasks.get(take.task!)?.assignee, take.vehicle);
});

test("quiet when nothing changes: no plan churn without new events", () => {
  const w = new World();
  w.until(at("03:12"));
  const n = w.planner.proposals.length;
  // Nobody decides; between 03:12 and 03:13 (before jamming) nothing new happens.
  w.until(at("03:12") + 55);
  assert.equal(w.planner.proposals.length, n, "no new proposals while the situation is unchanged");
});

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`fuzz: random faults and decisions keep every invariant (seed ${seed})`, () => {
    const r = rng(seed);
    const w = new World();
    const ids = w.sim.vehicles.map((v) => v.spec.id);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
    w.operator = (p, h) => {
      if (r() < 0.5) return; // operator takes time
      for (const i of p.issues) h.planner.decideIssue(p.id, i.id, r() < 0.8 ? "approve" : "reject", r() < 0.1 ? "exclude-vehicle" : undefined);
    };
    for (let k = 0; k < 30; k++) {
      w.for(60 + Math.floor(r() * 180));
      const kind = pick(["battery", "motor", "sensor", "gnss", "radio", "repair", "battery", "jamming", "stop-jamming", "request"] as const);
      const vehicle = pick(ids);
      if (kind === "battery") w.sim.inject({ kind, vehicle, energy: r() < 0.3 ? 0 : r() * 0.4 });
      else if (kind === "jamming") w.sim.inject({ kind, center: [25.1 + r() * 0.4, 54.25 + r() * 0.2], radiusM: 2000 + r() * 6000, effects: r() < 0.5 ? ["radio", "gnss"] : ["radio"] });
      else if (kind === "stop-jamming") { const z = w.sim.zones.find((x) => x.active); if (z) w.sim.inject({ kind, zone: z.id }); }
      else if (kind === "request") w.sim.inject({ kind, to: pick(w.sim.scenario.sites.filter((s) => s.kind !== "forward_support_point").map((s) => s.id)), priority: pick([1, 2, 3]), cargo: { kind: "ammo", kg: 200 }, label: "ammo" });
      else w.sim.inject({ kind, vehicle } as never);
    }
  });
}

test("delegated authority: ROUTINE acts when nothing is given up, asks on trade-offs; ASK ALL never acts", () => {
  const routine = new World();
  routine.planner.setAuthority("routine");
  routine.until(at("03:18"));
  const all = routine.planner.proposals.flatMap((p) => p.issues.map((i) => ({ p, i })));
  const battery = all.find(({ i }) => i.key === "energy:ROVER-3");
  assert.ok(battery, "battery problem raised");
  assert.equal(battery.i.autoBy, "routine", "ROVER-3 home + takeover from base gives nothing up: done automatically");
  assert.ok(battery.i.changeIds.every((id) => battery.p.changes.find((c) => c.id === id)?.decidedBy === "shepherd"));
  const pending = routine.pendingProposals().flatMap((p) => p.issues.filter((i) => i.changeIds.some((id) => p.changes.find((c) => c.id === id)?.status === "pending")));
  assert.ok(pending.length > 0, "something still needs the operator");
  for (const i of pending) assert.ok((i.needsYou?.length ?? 0) > 0, `pending "${i.problem}" says why it needs a human`);
  assert.ok(pending.some((i) => i.needsYou!.some((w) => /P1/.test(w))), "the P1 medical request waits for the operator");

  const ask = new World();
  ask.until(at("03:18"));
  assert.ok(ask.planner.proposals.every((p) => p.changes.every((c) => c.status !== "approved")), "ASK ALL approves nothing on its own");

  const auto = new World();
  auto.planner.setAuthority("auto");
  auto.until(at("03:18"));
  assert.equal(auto.pendingProposals().length, 0, "AUTO + REPORT leaves nothing waiting");
});

test("raising authority never approves plans that were already waiting", () => {
  const w = new World();
  w.until(at("03:11"));
  const waiting = w.pending();
  assert.ok(waiting.length > 0, "a plan is waiting at ASK ALL");
  w.planner.setAuthority("auto");          // the operator clicks AUTO just to have a look
  w.for(15);
  for (const c of waiting) assert.notEqual(c.status, "approved", `${c.title} was approved without the operator`);
});

test("a decided problem moves from IN PROGRESS to HISTORY once and never back", () => {
  const w = new World();
  w.planner.setAuthority("auto");
  const finished = new Set<string>();
  w.checks.push((x) => {
    if (Math.round(x.sim.t) % 10) return;
    for (const p of x.planner.state().proposals) for (const i of p.issues) {
      const cs = i.changeIds.map((id) => p.changes.find((c) => c.id === id)!).filter((c) => c.status === "approved");
      if (!cs.length) continue;
      const underway = cs.some((c) => c.progress?.state === "underway" || c.progress?.state === "unknown");
      const key = `${p.id}/${i.id}`;
      if (!underway) finished.add(key);
      else assert.ok(!finished.has(key), `${p.label} "${i.problem}" went back to IN PROGRESS at t=${Math.round(x.sim.t)}`);
    }
  });
  w.until(at("05:00"));
  assert.ok(finished.size >= 3, "several problems were completed");
});

test("vehicle profile: per-vehicle overrides and load change speed and energy", async () => {
  const { profileOf, loadSpeedFactor, loadEnergyFactor, energyForMetres, PROFILE_DEFAULTS } = await import("@shepherd/shared");
  const ugv = profileOf("ugv.tracked");
  assert.deepEqual(ugv, PROFILE_DEFAULTS["ugv.tracked"], "no overrides = per-type defaults");
  const slow = profileOf("ugv.tracked", { cruiseKmh: 10, capacityKg: 400 });
  assert.equal(slow.cruiseKmh, 10); assert.equal(slow.capacityKg, 400); assert.equal(slow.energyPerKm, ugv.energyPerKm);
  assert.equal(loadSpeedFactor(ugv, 0), 1);
  assert.ok(Math.abs(loadSpeedFactor(ugv, ugv.capacityKg) - (1 - ugv.loadSpeedPenalty)) < 1e-9, "full load is slower");
  assert.ok(loadEnergyFactor(ugv, ugv.capacityKg) > 1, "full load costs more energy");
  assert.ok(energyForMetres(ugv, 10_000, 800) > energyForMetres(ugv, 10_000, 0));

  // In the simulation: a loaded rover drives slower and drains faster than the same rover empty.
  const w = new World();
  const r1 = w.v("ROVER-1"); // 700 kg of ammo on board
  assert.equal(r1.profile.capacityKg, 800, "the scenario sets the profile");
  const e0 = r1.state.energy;
  w.for(60);
  const usedLoaded = e0 - r1.state.energy;
  assert.ok(r1.state.spd < 20 * 1.0001, "loaded speed is at most the 20 km/h reference");
  assert.ok(usedLoaded > 0, "it used energy while driving");
  assert.ok(r1.state.availableAt !== undefined && r1.state.availableAt > w.sim.t, "a delivering rover is busy until it arrives and unloads");
  const idle = w.v("ROVER-5");
  assert.equal(idle.state.availableAt, w.sim.t, "an idle rover is available now");
});

test("cost sanity: branch and bound equals brute force on random instances; every step's cost is the sum of its parts", async () => {
  const { branchAndBound } = await import("../src/planner");
  const r = rng(42);
  for (let k = 0; k < 300; k++) {
    const needs = 1 + Math.floor(r() * 4), vehicles = ["A", "B", "C", "D"].slice(0, 1 + Math.floor(r() * 4));
    const options = Array.from({ length: needs }, () => vehicles.map((v) => {
      const feasible = r() < 0.7;
      return { vehicle: v, feasible, cost: feasible ? r() * 100 : Infinity, value: "", note: "", run: () => {} };
    }));
    const unserved = Array.from({ length: needs }, () => 50 + r() * 200);
    // brute force: every assignment of each need to one of its feasible options or "unserved", vehicles used once
    let best = Infinity;
    const rec = (i: number, used: Set<string>, cost: number) => {
      if (i === needs) { best = Math.min(best, cost); return; }
      rec(i + 1, used, cost + unserved[i]);
      for (const o of options[i]) if (o.feasible && !used.has(o.vehicle)) { used.add(o.vehicle); rec(i + 1, used, cost + o.cost); used.delete(o.vehicle); }
    };
    rec(0, new Set(), 0);
    const bb = branchAndBound(options as never, unserved);
    assert.ok(Math.abs(bb.cost - best) < 1e-9, `instance ${k}: branch and bound ${bb.cost} vs brute force ${best}`);
    // the returned choice really costs what it claims and respects "each vehicle once"
    let claimed = 0; const used = new Set<string>();
    bb.choice.forEach((j, i) => { if (j < 0) claimed += unserved[i]; else { claimed += options[i][j].cost; assert.ok(!used.has(options[i][j].vehicle)); used.add(options[i][j].vehicle); } });
    assert.ok(Math.abs(claimed - bb.cost) < 1e-9, `instance ${k}: choice costs ${claimed}, reported ${bb.cost}`);
  }
  // in the storyline: every proposed step's cost equals the sum of its (unrounded) parts, and optimal ≤ greedy
  const w = new World();
  w.until(at("03:18"));
  for (const p of w.planner.proposals) {
    // ranked: fewer missed primary deadlines, then less value lost, then lower cost
    const o = p.search.objective!, g = p.search.greedyObjective!;
    const rank = (x: typeof o) => [x.deadlinesMissed, x.valueLost, x.cost];
    const [a, b] = [rank(o), rank(g)];
    const k = a.findIndex((v, i) => Math.abs(v - b[i]) > 1e-6);
    assert.ok(k < 0 || a[k] < b[k], `${p.label}: optimal ${a} ranks worse than greedy ${b}`);
    for (const c of p.changes) if (c.cost !== undefined && c.breakdown) {
      const sum = c.breakdown.reduce((n, b) => n + b.value, 0);
      assert.ok(Math.abs(sum - c.cost) < 1e-9, `${c.title}: cost ${c.cost} vs parts ${sum}`);
      for (const a of c.alternatives) if (a.cost !== undefined && a.breakdown) assert.ok(Math.abs(a.breakdown.reduce((n, b) => n + b.value, 0) - a.cost) < 1e-9);
    }
  }
});

test("capacity, cargo kind and quantity on board decide who can take a load", () => {
  const w = new World();
  w.until(at("03:16"));
  // ROVER-6 can't carry medical and ROVER-5 can only carry 100 kg: the 120 kg medical request must go elsewhere
  w.v("ROVER-6").profile.cargoKinds = ["ammo", "water"];
  w.v("ROVER-5").profile.capacityKg = 100;
  w.until(at("03:18"));
  const med = w.pendingProposals().flatMap((p) => p.changes).find((c) => c.task === "T-MED" && c.kind === "assign");
  assert.ok(!med || (med.vehicle !== "ROVER-6" && med.vehicle !== "ROVER-5"), `medical went to ${med?.vehicle}`);
  const alts = w.planner.proposals.flatMap((p) => p.changes).filter((c) => c.task === "T-MED").flatMap((c) => c.alternatives);
  assert.ok(alts.some((a) => a.vehicle === "ROVER-6" && /not equipped for medical/.test(a.note)), "ROVER-6: not equipped");
  assert.ok(alts.some((a) => a.vehicle === "ROVER-5" && /can carry 100 kg/.test(a.note)), "ROVER-5: over capacity");
});

test("cargo on board counts only if there is enough of it, and loading happens at the task's origin", async () => {
  const { carries } = await import("@shepherd/shared");
  assert.equal(carries({ kind: "ammo", kg: 700 }, { kind: "ammo", kg: 600 }), true);
  assert.equal(carries({ kind: "ammo", kg: 200 }, { kind: "ammo", kg: 600 }), false, "not enough on board");
  assert.equal(carries({ kind: "water", kg: 700 }, { kind: "ammo", kg: 100 }), false, "wrong kind");
  const w = new World();
  w.until(30);
  // a task whose cargo waits at 1st Company, not at the FSP
  w.sim.tasks.set("T-ORIGIN", { id: "T-ORIGIN", type: "deliver", label: "Deliver 100 kg water to 2nd Coy", priority: 3, status: "pending", assignee: null,
    cargo: { kind: "water", kg: 100 }, from: "COY1", to: "COY2", createdT: w.sim.t, completion: "Arrived + 2 min unload" });
  w.sim.cmdDeliver("ROVER-5", "T-ORIGIN");
  const m = w.v("ROVER-5").mode;
  assert.equal(m.kind, "drive");
  if (m.kind === "drive") assert.ok(haversineM(m.leg.to, w.sim.site("COY1")) < 1, "first leg goes to the origin (COY1) to load");
});

test("evaluation: runScenario is deterministic and reports the outcome", async () => {
  const { runScenario, listScenarios } = await import("./harness");
  const sets = new Set(listScenarios().map((s) => s.set));
  assert.ok(sets.has("tuning") && sets.has("evaluation"), "both scenario sets exist");
  const a = runScenario("tuning-storyline", { checks: false });
  const b = runScenario("tuning-storyline", { checks: false });
  const { computeMs: _a, ...ma } = a, { computeMs: _b, ...mb } = b;
  assert.deepEqual(ma, mb, "same scenario, same outcome");
  assert.equal(a.primaryMissed, 0, "the medical request is on time in the storyline");
  assert.ok(a.deliveriesDone >= 4);
});

test("Hungarian assignment equals brute force on random ranked instances (the large-problem fallback)", async () => {
  const { hungarianChoice, branchAndBound } = await import("../src/planner");
  const r = rng(7);
  for (let k = 0; k < 300; k++) {
    const needs = 1 + Math.floor(r() * 4), vehicles = ["A", "B", "C", "D", "E"].slice(0, 1 + Math.floor(r() * 5));
    const options = Array.from({ length: needs }, () => vehicles.map((v) => {
      const feasible = r() < 0.7;
      const vec = [r() < 0.2 ? 1 : 0, r() < 0.3 ? 10 : 0, Math.round(r() * 1000) / 10];
      return { vehicle: v, feasible, cost: vec[2], vec, value: "", note: "", run: () => {} };
    }));
    const unserved = Array.from({ length: needs }, () => [r() < 0.5 ? 1 : 0, 40, 50 + Math.round(r() * 2000) / 10]);
    const exact = branchAndBound(options as never, unserved);
    const h = hungarianChoice(options as never, unserved);
    assert.deepEqual(h.costVec.map((x) => Math.round(x * 1e6)), exact.costVec.map((x) => Math.round(x * 1e6)), `instance ${k}`);
  }
});

test("scale: with 200 vehicles the storyline still plans, each plan in well under the worker's 5 s limit", async () => {
  const { readFileSync } = await import("node:fs");
  const { ScenarioSchema } = await import("@shepherd/shared");
  const sc = ScenarioSchema.parse(JSON.parse(readFileSync(new URL("../../../data/scenarios/lt-brigade45-0310-x200.json", import.meta.url), "utf8")));
  assert.equal(sc.vehicles.length, 200);
  const w = new World(sc);
  w.checks = []; // speed: the invariants run on the 14-vehicle tests
  w.until(at("03:18"));
  assert.ok(w.planner.proposals.some((p) => p.issues.some((i) => i.key === "energy:ROVER-3")), "03:10 battery plan");
  assert.ok(w.planner.proposals.some((p) => p.changes.some((c) => c.task === "T-MED")), "03:17 medical plan");
  for (const p of w.planner.proposals) assert.ok(p.solveMs < 1500, `${p.label} took ${p.solveMs} ms`);
  for (const c of w.planner.proposals.flatMap((p) => p.changes)) assert.ok(c.alternatives.length <= 30, `${c.title}: ${c.alternatives.length} alternatives listed (should be summarised)`);
});

test("planning a little ahead: with no free rover, a busy one takes the job right after its current delivery", async () => {
  const { baseScenario } = await import("./harness");
  const w = new World({ ...baseScenario(), script: [] }); // no storyline events: just this situation
  w.until(120);
  // the two spare rovers at base are out of action: only busy rovers remain
  w.sim.inject({ kind: "motor", vehicle: "ROVER-5" });
  w.sim.inject({ kind: "motor", vehicle: "ROVER-6" });
  w.for(30);
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.sim.inject({ kind: "request", to: "COY1", priority: 3, cargo: { kind: "water", kg: 200 }, label: "water" });
  w.for(60);
  const step = w.planner.proposals.flatMap((p) => p.changes).find((c) => c.kind === "assign" && /after its current job/.test(c.title));
  assert.ok(step, "a busy rover is proposed for after its current job");
  const rover = w.v(step!.vehicle);
  const task = [...w.sim.tasks.values()].find((t) => t.cargo?.kind === "water" && t.to === "COY1" && t.createdT > 0)!;
  assert.equal(rover.queued, task.id, "queued on the rover");
  assert.notEqual(rover.state.taskId, task.id, "it is still on its current job");
  w.until(4 * 3600);
  assert.equal(task.status, "done", `the queued delivery was made (status ${task.status})`);
  assert.equal(task.assignee, step!.vehicle);
});

test("search and queued-job commands pass the server's command batch", async () => {
  const { executeBatch } = await import("../src/commands");
  const w = new World();
  w.until(60);
  w.sim.inject({ kind: "search-request", center: [25.22, 54.40], radiusM: 1000, priority: 2 });
  const search = [...w.sim.tasks.values()].find((t) => t.type === "search")!;
  const res = executeBatch(w.sim, [{ kind: "search", vehicle: "HAWK-1", task: search.id }]);
  assert.ok(res.ok, res.detail);
  assert.equal(search.assignee, "HAWK-1");
  w.sim.inject({ kind: "request", to: "COY1", priority: 3, cargo: { kind: "water", kg: 100 }, label: "water" });
  const req = [...w.sim.tasks.values()].find((t) => t.cargo?.kind === "water" && t.createdT > 0)!;
  const res2 = executeBatch(w.sim, [{ kind: "queue", vehicle: "ROVER-1", task: req.id, factors: w.sim.roads.g.edges.map(() => 1) }]);
  assert.ok(res2.ok, res2.detail);
  assert.equal(w.sim.queuedTask("ROVER-1"), req.id);
});

// ---- dependable at scale: jamming, relays and fast-forward with 50 and 200 vehicles
/** Every ground unit out of contact for over 2 min has a relay on its way or is reported as unreachable: none silently lost. */
function unaccounted(w: World): string[] {
  const relayed = new Set(w.planner.proposals.flatMap((p) => p.changes).filter((c) => c.kind === "relay" && c.status === "approved").flatMap((c) => c.verifies ?? []));
  const reported = w.sim.events.filter((e) => /No feasible relay/.test(e.text)).map((e) => e.text);
  return w.sim.vehicles.filter((v) => !v.report.contact && !v.spec.type.startsWith("uav") && !v.depleted && w.sim.t - v.report.lastContact > 120)
    .map((v) => v.spec.id).filter((id) => !relayed.has(id) && !reported.some((t) => new RegExp(`\\b${id}\\b(?!-)`).test(t)));
}

const scaled = async (n: 50 | 200) => {
  const { readFileSync } = await import("node:fs");
  const { ScenarioSchema } = await import("@shepherd/shared");
  return ScenarioSchema.parse(JSON.parse(readFileSync(new URL(`../../../data/scenarios/lt-brigade45-0310-x${n}.json`, import.meta.url), "utf8")));
};

test("scale: copied relays wait landed at base, so jamming still cuts units off", async () => {
  const w = new World(await scaled(200)); w.checks = [];
  assert.equal(w.v("RELAY-1-1").state.status, "landed", "a copied relay starts on standby at the FSP");
  w.until(at("03:13") + 60);
  const cut = w.sim.vehicles.filter((v) => !v.report.contact && !v.spec.type.startsWith("uav"));
  assert.ok(cut.length >= 5, `the 03:13 jamming cuts units off (${cut.length})`);
});

test("scale: with 50 vehicles SHEPHERD restores contact after the 03:13 jamming, using the fastest drone", async () => {
  const w = new World(await scaled(50)); w.checks = [];
  w.until(at("03:14"));
  const relay = w.planner.proposals.flatMap((p) => p.changes).find((c) => c.kind === "relay");
  assert.ok(relay, "a relay is proposed");
  // pausing a scouting run is not 'value lost': the HAWK 4 min away beats a relay 28 min away at base
  assert.match(relay!.vehicle, /^HAWK-2/, `chosen ${relay!.vehicle}`);
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.until(at("03:35"));
  const cut = w.sim.vehicles.filter((v) => !v.report.contact && !v.spec.type.startsWith("uav") && !v.depleted);
  assert.ok(cut.length <= 2, `most units back in contact (still out: ${cut.map((v) => v.spec.id).join(", ")})`);
  assert.deepEqual(unaccounted(w), [], "no unit silently lost");
});

test("scale: with 200 vehicles units are split between several relays, and a long jump stays fast", async () => {
  const sc = await scaled(200);
  const t0 = performance.now();
  const sim = new World(sc).sim; sim.seek(at("03:14"));
  assert.ok(performance.now() - t0 < 6000, `fast-forward to 03:14 took ${Math.round(performance.now() - t0)} ms`);
  const w = new World(sc); w.checks = [];
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.until(at("03:35"));
  const relays = w.planner.proposals.flatMap((p) => p.changes).filter((c) => c.kind === "relay" && c.status === "approved");
  assert.ok(relays.length >= 2, `several relays sent (${relays.length})`);
  assert.deepEqual(unaccounted(w), [], "no unit silently lost");
  for (const c of w.planner.proposals.flatMap((p) => p.changes)) assert.ok(c.alternatives.length <= 30, `${c.title}: ${c.alternatives.length} alternatives`);
});

test("a route beyond radio range: the plan says so, the rover keeps driving its approved route and arrives on the planned time", async () => {
  const { baseScenario } = await import("./harness");
  const w = new World({ ...baseScenario(), script: [] });
  w.until(595);
  w.sim.inject({ kind: "request", to: "COY3", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "medical" });
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.until(640);
  const p = w.planner.proposals.find((x) => x.changes.some((c) => c.kind === "assign" && w.sim.tasks.get(c.task!)?.to === "COY3"))!;
  const step = p.changes.find((c) => c.kind === "assign")!;
  assert.match(p.issues[0].story!.result, /leaves radio range/, "the card warns about the stretch out of radio range");
  const planned = p.createdT + step.etaS!;
  const task = w.sim.tasks.get(step.task!)!;
  w.until(planned + 15 * 60);
  assert.equal(task.status, "done", "delivered");
  assert.ok(task.doneT! <= planned + 10 * 60, `arrived ${Math.round((task.doneT! - planned) / 60)} min after the planned time`);
  assert.ok(w.sim.events.some((e) => e.vehicle === step.vehicle && /continuing its approved route/.test(e.text)), "kept driving when out of contact");
});
