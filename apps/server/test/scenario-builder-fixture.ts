import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import type { Scenario, ScenarioDraft } from "@shepherd/shared";
import { ScenarioRegistry, hashDocument } from "../src/scenario-builder/registry";

export function scenarioFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "shepherd-builder-test-"));
  t.after(() => {
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith("shepherd-builder-test-")) throw new Error("Unsafe test cleanup path");
    rmSync(directory, { recursive: true, force: true });
  });
  const base = JSON.parse(readFileSync(new URL("../../../data/scenarios/lt-brigade45-0310.json", import.meta.url), "utf8")) as Scenario;
  const bases = join(directory, "bases"), generated = join(directory, "generated");
  mkdirSync(bases); writeFileSync(join(bases, `${base.id}.json`), JSON.stringify(base));
  const registry = new ScenarioRegistry(bases, generated);
  const draft: ScenarioDraft = { id: randomUUID(), baseId: base.id, baseHash: hashDocument(base), revision: 0, name: "Test exercise", originalPrompt: "A battery fault",
    settings: { durationSeconds: 2700, difficulty: "medium", allowedKinds: ["battery-fault", "new-task", "jamming"] },
    events: [{ id: "fault-1", kind: "battery-fault", atSeconds: 60, rationale: "Pilot takeover exercise", vehicle: base.vehicles[0].id, energy: 0.25, note: "Test fault" }] };
  return { base, draft, registry, directory, generated, bases };
}
