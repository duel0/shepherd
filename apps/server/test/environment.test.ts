// Environment model: road roughness, weather, river current, blocked roads, and what the operator knows.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  airEffect, defaultEnvironment, haversineM, profileOf, riverKmh, roadEffect, ROUGH_ENERGY, type LonLat,
} from "@shepherd/shared";
import { World } from "./harness";

test("road effects: rain turns unpaved roads to mud, damage makes them very rough, a crater blocks them", () => {
  const env = defaultEnvironment();
  const p: LonLat = [25.2, 54.35];
  assert.equal(roadEffect(env, 2, p).speedFactor, 1, "normal surface: no extra slowdown");
  env.weather[0].rain = 2;
  const mud = roadEffect(env, 2, p);
  assert.equal(mud.roughness, 3); assert.ok(mud.speedFactor < 1); assert.match(mud.note ?? "", /mud/);
  assert.equal(roadEffect(env, 0, p).roughness, 0, "asphalt does not turn to mud");
  env.roads.push({ id: "RC-1", name: "crater", center: p, radiusM: 500, condition: "blocked" });
  assert.equal(roadEffect(env, 0, p).blocked, true);
  assert.ok(ROUGH_ENERGY[3] > ROUGH_ENERGY[0], "rough roads cost more energy");
});

test("air and river effects: wind grounds a multirotor above its limit; current speeds a boat downstream", () => {
  const multi = profileOf("uav.multirotor"), vtol = profileOf("uav.vtol"), boat = profileOf("usv.surface");
  const gale = { ...defaultEnvironment().weather[0], windKmh: 48, windFromDeg: 270 };
  assert.equal(airEffect(multi, gale, 90).grounded, true, `multirotor limit ${multi.maxWindKmh} km/h`);
  assert.equal(airEffect(vtol, gale, 90).grounded, false, `VTOL limit ${vtol.maxWindKmh} km/h`);
  assert.ok(airEffect(vtol, gale, 90).groundKmh > vtol.cruiseKmh, "tailwind: faster over ground");
  assert.ok(airEffect(vtol, gale, 270).groundKmh < vtol.cruiseKmh, "headwind: slower");
  assert.ok(riverKmh(boat, 6, true) > riverKmh(boat, 6, false), "downstream faster than upstream");
});

/** A point on a driving rover's route, `ahead` metres in front of it. */
function pointAhead(w: World, id: string, ahead: number): LonLat {
  const m = w.v(id).mode;
  assert.equal(m.kind, "drive", `${id} is driving`);
  if (m.kind !== "drive") throw new Error();
  let acc = 0;
  for (let i = 1; i < m.route.path.length; i++) {
    const d = haversineM(m.route.path[i - 1], m.route.path[i]);
    if (acc >= m.progressM + ahead) return m.route.path[i];
    acc += d;
  }
  return m.route.path.at(-1)!;
}

test("a cratered road: the rover stops when it reaches it, reports it, and SHEPHERD re-routes around it", () => {
  const w = new World();
  w.until(60);
  const crater = pointAhead(w, "ROVER-1", 2500);
  w.sim.inject({ kind: "road-condition", center: crater, radiusM: 200, condition: "blocked", name: "bridge out" });
  assert.equal(w.sim.known.roads.length, 0, "the operator doesn't know yet");
  // operator approves everything from now on
  w.operator = (p, h) => h.planner.approveAll(p.id);
  w.for(30 * 60);
  // either it reached the crater and reported it, or recon reported it first and SHEPHERD re-routed it in time
  const reported = w.sim.events.some((e) => /bridge out/.test(e.text));
  assert.ok(reported, "the crater was reported (by the rover or by recon)");
  assert.ok(w.sim.known.roads.some((r) => r.name === "bridge out"), "the crater is now known");
  const plan = w.planner.proposals.find((p) => p.issues.some((i) => /road blocked|bridge out|blocked/.test(`${i.problem} ${i.cause} ${i.story?.what ?? ""}`)));
  assert.ok(plan, "a plan explains the blocked road");
  const task = [...w.sim.tasks.values()].find((t) => t.id === "T-ROVER-1")!;
  assert.equal(task.status === "assigned" || task.status === "done", true, `the ammo is on its way again (status ${task.status})`);
  // the new route doesn't go through the crater
  const r1 = w.v("ROVER-1");
  if (r1.mode.kind === "drive") for (const q of r1.mode.route.path) assert.ok(haversineM(q, crater) > 200, "new route avoids the crater");
});

test("wind above the limit sends multirotor relays home and the planner won't use them", () => {
  const w = new World();
  w.until(60);
  w.sim.inject({ kind: "weather", windKmh: 48, windFromDeg: 270 });
  w.for(30);
  const relay = w.v("RELAY-1");
  assert.ok(relay.mode.kind === "goto" && relay.mode.then === "land", "RELAY-1 (multirotor) returns to base");
  assert.equal(w.v("HAWK-1").mode.kind === "goto" && (w.v("HAWK-1").mode as { then?: unknown }).then === "land", false, "HAWK-1 (VTOL, 55 km/h limit) keeps flying");
  assert.ok(w.sim.events.some((e) => e.vehicle === "RELAY-1" && /Wind 48/.test(e.text)), "it says why");
});

test("the operator learns about weather from reports and forecasts, not instantly", () => {
  const w = new World();
  w.until(60);
  // heavy rain far from every vehicle
  const far: LonLat = [24.95, 54.12];
  w.sim.inject({ kind: "weather", center: far, radiusM: 3000, rain: 2, name: "storm cell" });
  w.for(30);
  assert.ok(!w.sim.known.weather.some((c) => c.name === "storm cell"), "nobody has seen it yet");
  w.for(11 * 60); // next forecast
  assert.ok(w.sim.known.weather.some((c) => c.name === "storm cell"), "the forecast reports it");
});

test("river current: the boats are faster downstream than upstream", () => {
  const w = new World();
  w.sim.inject({ kind: "river-current", waterway: "merkys", currentKmh: 8 });
  const speeds = new Set<number>();
  w.checks.push((x) => { const s = x.v("SKIFF-1").state.spd; if (s) speeds.add(Math.round(s)); });
  w.for(90 * 60);
  const boat = w.v("SKIFF-1").profile.cruiseKmh;
  assert.ok([...speeds].some((s) => s > boat) && [...speeds].some((s) => s < boat), `saw ${[...speeds].join(", ")} km/h around ${boat}`);
});

test("search: SHEPHERD sends the best drone, it sweeps the area and the task completes; fog makes it slower", async () => {
  const run = (fog: boolean) => {
    const w = new World();
    w.until(60);
    if (fog) { w.sim.inject({ kind: "weather", fog: true }); w.for(11 * 60); }
    w.operator = (p, h) => h.planner.approveAll(p.id);
    const t0 = w.sim.t;
    w.sim.inject({ kind: "search-request", center: [25.22, 54.40], radiusM: 1500, priority: 1, label: "Search for a downed crew near Rūdninkai" });
    w.for(90 * 60);
    const task = [...w.sim.tasks.values()].find((t) => t.type === "search")!;
    const step = w.planner.proposals.flatMap((p) => p.changes).find((c) => c.kind === "search");
    return { task, step, took: (task.doneT ?? Infinity) - t0, story: w.planner.proposals.flatMap((p) => p.issues).find((i) => /search/i.test(i.story?.headline ?? "")) };
  };
  const clear = run(false);
  assert.ok(clear.step, "a search step was proposed");
  assert.match(clear.step!.vehicle, /^HAWK/, "a camera drone searches");
  assert.equal(clear.task.status, "done", `search done (coverage ${Math.round((clear.task.coverage ?? 0) * 100)} %)`);
  assert.ok((clear.task.coverage ?? 0) >= 0.9);
  assert.match(clear.story?.story?.steps[0]?.text ?? "", /lawnmower/);
  const foggy = run(true);
  assert.ok(foggy.took > clear.took, `fog: ${Math.round(foggy.took / 60)} min vs ${Math.round(clear.took / 60)} min in clear weather`);
});
