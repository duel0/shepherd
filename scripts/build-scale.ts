// Builds the scale scenarios (50 and 200 vehicles) from the real one: the original 14 vehicles stay exactly as
// they are (so the 03:10 storyline still plays), and copies of them are added with spread-out positions,
// progress along their routes, energy and patrol/orbit areas. Run: npm run build:scale
import { readFileSync, writeFileSync } from "node:fs";

const base = JSON.parse(readFileSync("data/scenarios/lt-brigade45-0310.json", "utf8"));
const original = base.vehicles as Record<string, any>[];

function build(total: number) {
  const vehicles = original.map((v) => ({ ...v }));
  for (let k = 1; vehicles.length < total; k++) for (const v of original) {
    if (vehicles.length >= total) break;
    const c = structuredClone(v);
    c.id = `${v.id}-${k}`;
    const jitter = (a: number) => Math.round((a + (((k * 7919 + v.id.length * 104729) % 1000) / 1000 - 0.5) * 0.04) * 1e5) / 1e5;
    if (c.order.kind === "drive") c.order.startKm = Math.max(0, (c.order.startKm ?? 0) + ((k * 5) % 13) - 6);
    // copied relay drones wait landed at the FSP: only the two original relays fly, so jamming still cuts units off
    // (as in the 14-vehicle storyline) and SHEPHERD has a pool of relays to send where they are needed
    if (c.order.kind === "orbit" && c.type === "uav.multirotor") { c.order = { kind: "hold" }; c.pos = [base.sites.find((s: any) => s.kind === "forward_support_point").pos[0], base.sites.find((s: any) => s.kind === "forward_support_point").pos[1]]; c.energy = 1; }
    else if (c.order.kind === "orbit") { c.order.at = [jitter(c.order.at[0] + ((k % 5) - 2) * 0.04), jitter(c.order.at[1] + ((k % 3) - 1) * 0.03)]; c.pos = c.order.at; }
    else if (c.order.kind === "hold") c.pos = [jitter(c.pos[0]), jitter(c.pos[1])];
    // copies start healthy (the originals carry the storyline's problems): some spread, but no mass battery trouble
    c.energy = Math.round(Math.min(1, Math.max(0.78, c.energy + 0.1 - (k % 4) * 0.04)) * 100) / 100;
    vehicles.push(c);
  }
  return { ...base, id: `${base.id}-x${total}`, name: `${base.name} · ${total} vehicles`, vehicles };
}

for (const n of [50, 200]) {
  const s = build(n);
  writeFileSync(`data/scenarios/lt-brigade45-0310-x${n}.json`, JSON.stringify(s, null, 1));
  const types: Record<string, number> = {};
  for (const v of s.vehicles) types[v.type] = (types[v.type] ?? 0) + 1;
  console.log(`data/scenarios/lt-brigade45-0310-x${n}.json: ${s.vehicles.length} vehicles`, types);
}
