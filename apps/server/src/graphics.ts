// Tactical graphics (APP-6 control measures): FLOT and border from data/graphics,
// named supply routes routed on the real road network, checkpoints along MSRs.
import { existsSync, readFileSync } from "node:fs";
import { haversineM, type LonLat, type Scenario, type TacticalGraphics } from "@shepherd/shared";
import type { Roads } from "./roads";

export function buildGraphics(scenario: Scenario, roads: Roads, frontierFile: string): TacticalGraphics {
  const frontier = existsSync(frontierFile) ? JSON.parse(readFileSync(frontierFile, "utf8")) : { border: [], flot: [] };
  const site = (id: string) => scenario.sites.find((s) => s.id === id)?.pos;
  const cfg = scenario.graphics ?? { routes: [], phaseLines: [], checkpointEveryKm: 6 };
  const routes: TacticalGraphics["routes"] = [];
  const checkpoints: TacticalGraphics["checkpoints"] = [];
  let cp = 1;
  for (const r of cfg.routes) {
    const a = site(r.from), b = site(r.to);
    if (!a || !b) continue;
    const route = roads.route(a, b);
    if (!route) continue;
    routes.push({ name: r.name, kind: r.kind, path: route.path });
    if (r.kind === "MSR") {
      // A checkpoint every N km along the main supply route.
      let acc = 0, next = cfg.checkpointEveryKm * 1000;
      for (let i = 1; i < route.path.length; i++) {
        acc += haversineM(route.path[i - 1], route.path[i]);
        if (acc >= next) { checkpoints.push({ name: `CP ${cp++}`, pos: route.path[i] as LonLat }); next += cfg.checkpointEveryKm * 1000; }
      }
    }
  }
  return { border: frontier.border, flot: frontier.flot, routes, phaseLines: cfg.phaseLines, checkpoints };
}
