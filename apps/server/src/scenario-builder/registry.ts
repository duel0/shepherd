import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScenarioDraftSchema, ScenarioSchema, buildScenario, validateScenarioDraft, type Scenario, type ScenarioDraft, type ScenarioValidation } from "@shepherd/shared";

export const hashDocument = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const safeId = /^[a-z0-9-]{1,80}$/;
export interface GenerationRecord { provider: "codex" | "claude"; model?: string; at: string; prompt: string; explanation: string; eventsHash: string }
export interface SavedScenarioMetadata {
  schema: "shepherd.scenario-generation/v1"; createdAt: string; scenarioId: string; scenarioHash: string;
  baseId: string; baseHash: string; baseSnapshot: Scenario; draft: ScenarioDraft; generations: GenerationRecord[]; validation: ScenarioValidation;
}
export class ScenarioRegistry {
  constructor(private baseDirectory: string, private generatedDirectory: string) {}
  list() {
    const base = readdirSync(this.baseDirectory).filter((f) => f.endsWith(".json")).map((f) => ({ id: f.slice(0, -5), generated: false }));
    const generated = existsSync(this.generatedDirectory) ? readdirSync(this.generatedDirectory).filter((f) => f.endsWith(".scenario.json"))
      .map((f) => ({ id: f.slice(0, -14), generated: true })) : [];
    return [...base, ...generated].flatMap(({ id, generated }) => {
      try {
        const scenario = this.load(id);
        return [{ id, name: scenario.name, vehicles: scenario.vehicles.length, generated }];
      } catch (error) {
        if (!generated) throw error;
        return []; // A damaged generated version must not break the demo's scenario selector.
      }
    });
  }
  load(id: string): Scenario {
    if (!safeId.test(id)) throw new Error("Invalid scenario identifier");
    const generated = id.startsWith("generated-");
    const file = generated ? join(this.generatedDirectory, `${id}.scenario.json`) : join(this.baseDirectory, `${id}.json`);
    if (!existsSync(file)) throw new Error(`Unknown scenario ${id}`);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    ScenarioSchema.parse(raw);
    if (generated) {
      const metadata = this.metadata(id);
      const draft = ScenarioDraftSchema.parse(metadata.draft);
      ScenarioSchema.parse(metadata.baseSnapshot);
      if (metadata.scenarioId !== id || metadata.scenarioHash !== hashDocument(raw)
        || metadata.baseHash !== hashDocument(metadata.baseSnapshot)
        || draft.baseHash !== metadata.baseHash || draft.baseId !== metadata.baseId
        || hashDocument(buildScenario(metadata.baseSnapshot, draft, id)) !== metadata.scenarioHash)
        throw new Error("Saved scenario or metadata changed; validate and save a new version.");
    }
    // Preserve fields outside the generation scope, including extra base metadata.
    return { ...raw, zones: raw.zones ?? [], script: raw.script ?? [] } as Scenario;
  }
  metadata(id: string): SavedScenarioMetadata {
    if (!safeId.test(id) || !id.startsWith("generated-")) throw new Error("Not a generated scenario");
    const value = JSON.parse(readFileSync(join(this.generatedDirectory, `${id}.meta.json`), "utf8")) as SavedScenarioMetadata;
    if (value.schema !== "shepherd.scenario-generation/v1") throw new Error("Invalid scenario metadata");
    return value;
  }
  base(id: string) { const scenario = this.load(id); return { scenario, hash: hashDocument(scenario) }; }
  save(base: Scenario, draft: ScenarioDraft, generations: GenerationRecord[], validation: ScenarioValidation) {
    if (draft.baseHash !== hashDocument(base)) throw new Error("Base hash does not match the draft");
    validation = validateScenarioDraft(base, draft);
    const id = `generated-${randomUUID()}`;
    const scenario = buildScenario(base, draft, id);
    const metadata: SavedScenarioMetadata = { schema: "shepherd.scenario-generation/v1", createdAt: new Date().toISOString(),
      scenarioId: id, scenarioHash: hashDocument(scenario), baseId: draft.baseId, baseHash: hashDocument(base), baseSnapshot: structuredClone(base),
      draft: structuredClone(draft), generations: structuredClone(generations), validation };
    mkdirSync(this.generatedDirectory, { recursive: true });
    const file = join(this.generatedDirectory, `${id}.scenario.json`), meta = join(this.generatedDirectory, `${id}.meta.json`);
    // Publish the scenario last; a crash between writes cannot expose an incomplete registry entry.
    writeFileSync(`${meta}.tmp`, JSON.stringify(metadata, null, 2) + "\n", { flag: "wx" });
    renameSync(`${meta}.tmp`, meta);
    writeFileSync(`${file}.tmp`, JSON.stringify(scenario, null, 2) + "\n", { flag: "wx" });
    renameSync(`${file}.tmp`, file);
    return { id, scenario, metadata };
  }
}
