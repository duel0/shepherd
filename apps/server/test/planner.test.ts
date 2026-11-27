import { test } from "node:test";
import assert from "node:assert/strict";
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
