import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ScenarioSchema, type LonLat } from "@shepherd/shared";
import { Roads } from "./roads";
import { Dem } from "./dem";
import { Simulation } from "./sim";

export const dataDir = fileURLToPath(new URL("../../../data/", import.meta.url));
export function createWorld() {
  const roads = new Roads(`${dataDir}roads.json`);
  const dem = new Dem(`${dataDir}dem`);
  const waterways = new Map<string, LonLat[]>(
    readdirSync(`${dataDir}water`).filter((f) => f.endsWith(".json"))
      .map((f) => { const w = JSON.parse(readFileSync(`${dataDir}water/${f}`, "utf8")); return [w.name, w.path]; }),
  );
  const scenario = ScenarioSchema.parse(JSON.parse(readFileSync(`${dataDir}${process.env.SCENARIO ?? "scenarios/lt-brigade45-0310.json"}`, "utf8")));
  return { scenario, roads, dem, waterways, sim: new Simulation(scenario, roads, dem, waterways) };
}
