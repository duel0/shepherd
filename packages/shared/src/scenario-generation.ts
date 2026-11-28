import { z } from "zod";
import { ScenarioSchema, type Scenario, type ScriptEvent } from "./types";
import { profileOf, cannotCarry } from "./profile";

export const EVENT_KINDS = ["battery-fault", "jamming", "new-task"] as const;
const identifier = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
const text = z.string().max(240);
const common = { id: identifier, atSeconds: z.number().int().min(0).max(21600), rationale: text };
export const ProposedEventSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("battery-fault"), vehicle: identifier, energy: z.number().min(0).max(1), note: text }).strict(),
  z.object({ ...common, kind: z.literal("jamming"), zone: identifier, active: z.boolean() }).strict(),
  z.object({ ...common, kind: z.literal("new-task"), from: identifier, to: identifier,
    cargo: z.object({ kind: z.string().min(1).max(60), kg: z.number().positive().max(100000) }).strict(),
    priority: z.number().int().min(1).max(4), deadlineSeconds: z.number().int().min(0).max(21600), label: text.min(1) }).strict(),
]);
export type ProposedEvent = z.infer<typeof ProposedEventSchema>;
export const GenerationSettingsSchema = z.object({ durationSeconds: z.number().int().min(60).max(21600),
  difficulty: z.enum(["low", "medium", "high"]), allowedKinds: z.array(z.enum(EVENT_KINDS)).min(1).max(3)
    .refine((v) => new Set(v).size === v.length, "Event types must be unique") }).strict();
export const ScenarioDraftSchema = z.object({ id: z.string().uuid(), baseId: identifier, baseHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().min(0).max(1000000), name: z.string().min(1).max(120),
  originalPrompt: z.string().max(8000), settings: GenerationSettingsSchema,
  events: z.array(ProposedEventSchema).max(200) }).strict();
export type ScenarioDraft = z.infer<typeof ScenarioDraftSchema>;
export const GenerationOutputSchema = z.object({ events: z.array(ProposedEventSchema).max(200), explanation: z.string().max(2000) }).strict();
export type GenerationOutput = z.infer<typeof GenerationOutputSchema>;
export interface ValidationIssue { path: string; message: string }
export interface ScenarioValidation { errors: ValidationIssue[]; warnings: ValidationIssue[] }

// Both SDKs receive exactly the same strict JSON Schema, independent of provider.
const string = { type: "string", maxLength: 240 };
const id = { type: "string", pattern: "^[a-zA-Z0-9-]{1,80}$" };
const seconds = { type: "integer", minimum: 0, maximum: 21600 };
const variant = (properties: Record<string, unknown>) => ({ type: "object", properties: {
  id, atSeconds: seconds, rationale: string, ...properties }, required: ["id", "atSeconds", "rationale", ...Object.keys(properties)], additionalProperties: false });
export const GENERATION_OUTPUT_JSON_SCHEMA = { type: "object", properties: {
  explanation: { type: "string", maxLength: 2000 }, events: { type: "array", maxItems: 200, items: { anyOf: [
    variant({ kind: { const: "battery-fault", type: "string" }, vehicle: id, energy: { type: "number", minimum: 0, maximum: 1 }, note: string }),
    variant({ kind: { const: "jamming", type: "string" }, zone: id, active: { type: "boolean" } }),
    variant({ kind: { const: "new-task", type: "string" }, from: id, to: id, label: { ...string, minLength: 1 },
      cargo: { type: "object", properties: { kind: { type: "string", minLength: 1, maxLength: 60 }, kg: { type: "number", exclusiveMinimum: 0, maximum: 100000 } }, required: ["kind", "kg"], additionalProperties: false },
      priority: { type: "integer", minimum: 1, maximum: 4 }, deadlineSeconds: seconds }),
  ] } } }, required: ["events", "explanation"], additionalProperties: false };

export function startSeconds(base: Scenario): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:Z|[+-]\d{2}:\d{2})$/.test(base.start) || !Number.isFinite(Date.parse(base.start)))
    throw new Error("The base must have a valid ISO start with timezone and zero seconds (current simulator time-format limit).");
  const h = Number(base.start.slice(11, 13)), m = Number(base.start.slice(14, 16));
  if (h > 23 || m > 59) throw new Error("Invalid base start clock");
  return h * 3600 + m * 60;
}
export function relativeClock(base: Scenario, relative: number): string {
  const value = startSeconds(base) + relative;
  if (!Number.isInteger(relative) || relative < 0 || value >= 86400) throw new Error("Times must remain within the base's local calendar day.");
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60].map((n) => String(n).padStart(2, "0")).join(":");
}
export function validateScenarioDraft(base: Scenario, input: unknown): ScenarioValidation {
  const errors: ValidationIssue[] = [], warnings: ValidationIssue[] = [];
  const parsed = ScenarioDraftSchema.safeParse(input);
  if (!parsed.success) return { errors: parsed.error.issues.map((e) => ({ path: e.path.join("."), message: e.message })), warnings };
  const draft = parsed.data;
  for (const [field, values] of [["vehicles", base.vehicles], ["sites", base.sites], ["zones", base.zones]] as const) {
    if (new Set(values.map((v) => v.id)).size !== values.length) errors.push({ path: `base.${field}`, message: "Base identifiers must be unique" });
  }
  try { relativeClock(base, draft.settings.durationSeconds); } catch (e) { errors.push({ path: "settings.durationSeconds", message: (e as Error).message }); }
  const ids = new Set<string>();
  let previous = -1;
  for (const [index, event] of draft.events.entries()) {
    const path = `events.${index}`;
    if (ids.has(event.id)) errors.push({ path: `${path}.id`, message: "Duplicate event identifier" });
    ids.add(event.id);
    if (event.atSeconds < previous) errors.push({ path: `${path}.atSeconds`, message: "Events must be in chronological order" });
    previous = event.atSeconds;
    if (event.atSeconds > draft.settings.durationSeconds) errors.push({ path, message: "Event exceeds exercise duration" });
    if (!draft.settings.allowedKinds.includes(event.kind)) errors.push({ path, message: "Event type is not allowed for this exercise" });
    if (event.kind === "battery-fault") {
      if (!base.vehicles.some((v) => v.id === event.vehicle)) errors.push({ path: `${path}.vehicle`, message: "Unknown vehicle" });
      if (event.energy <= 0.05) warnings.push({ path, message: "This fault may strand the vehicle; recovery is not guaranteed." });
    } else if (event.kind === "jamming") {
      if (!base.zones.some((z) => z.id === event.zone)) errors.push({ path: `${path}.zone`, message: "Unknown base jamming zone" });
    } else {
      for (const field of ["from", "to"] as const) if (!base.sites.some((s) => s.id === event[field])) errors.push({ path: `${path}.${field}`, message: "Unknown site" });
      if (event.deadlineSeconds < event.atSeconds || event.deadlineSeconds > draft.settings.durationSeconds) errors.push({ path: `${path}.deadlineSeconds`, message: "Deadline must follow the request and fit the exercise duration" });
      if (!base.vehicles.some((v) => v.capabilities.includes("cargo") && !cannotCarry(profileOf(v.type, v), event.cargo)))
        warnings.push({ path, message: "No base vehicle appears compatible with this load. Mission completion may be impossible." });
      if (event.deadlineSeconds - event.atSeconds < 600) warnings.push({ path, message: "Less than 10 minutes for loading, travel and unloading." });
    }
    if (index && event.atSeconds - draft.events[index - 1].atSeconds < 60) warnings.push({ path, message: "Events less than one minute apart may create high workload." });
  }
  warnings.push({ path: "settings", message: "Difficulty and spare-vehicle availability are advisory; mission feasibility is not guaranteed. Duration limits the timeline, not simulator runtime." });
  return { errors, warnings };
}

export function buildScenario(base: Scenario, draft: ScenarioDraft, scenarioId: string): Scenario {
  const validation = validateScenarioDraft(base, draft);
  if (validation.errors.length) throw new Error(validation.errors.map((e) => `${e.path}: ${e.message}`).join("; "));
  const script: ScriptEvent[] = draft.events.map((event) => {
    const at = relativeClock(base, event.atSeconds);
    if (event.kind === "battery-fault") return { at, kind: event.kind, vehicle: event.vehicle, energy: event.energy, note: event.note };
    if (event.kind === "jamming") return { at, kind: event.kind, zone: event.zone, active: event.active };
    return { at, kind: event.kind, from: base.sites.find((s) => s.id === event.to)!.name,
      task: { id: `GEN-${event.id}`, type: "deliver", label: event.label, cargo: event.cargo, from: event.from, to: event.to, priority: event.priority, deadline: relativeClock(base, event.deadlineSeconds) } };
  });
  const scenario = { ...structuredClone(base), id: scenarioId, name: draft.name, script };
  ScenarioSchema.parse(scenario);
  return scenario;
}
export function eventsFromBase(base: Scenario): ProposedEvent[] {
  const start = startSeconds(base);
  const relative = (clock: string) => { const [h, m, s = 0] = clock.split(":").map(Number); return h * 3600 + m * 60 + s - start; };
  return base.script.map((event, index): ProposedEvent => {
    const common = { id: `base-${index + 1}`, atSeconds: relative(event.at), rationale: "Imported from the base timeline" };
    if (event.kind === "battery-fault") return { ...common, kind: event.kind, vehicle: event.vehicle, energy: event.energy, note: event.note };
    if (event.kind === "jamming") return { ...common, kind: event.kind, zone: event.zone, active: event.active };
    return { ...common, kind: event.kind, from: event.task.from, to: event.task.to, cargo: event.task.cargo, priority: event.task.priority,
      deadlineSeconds: relative(event.task.deadline ?? "23:59:00"), label: event.task.label };
  });
}
