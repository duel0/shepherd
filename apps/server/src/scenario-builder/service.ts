import { randomUUID } from "node:crypto";
import { GenerationOutputSchema, ScenarioDraftSchema, validateScenarioDraft, type ScenarioDraft, type GenerationOutput, type ScenarioValidation } from "@shepherd/shared";
import { hashDocument, ScenarioRegistry, type GenerationRecord } from "./registry";
import type { ScenarioProvider } from "./providers";

export class BuilderError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export interface JobView {
  id: string; session: string; draftId: string; revision: number; fingerprint: string;
  status: "running" | "ready" | "failed" | "cancelled" | "timed-out";
  proposal?: GenerationOutput; validation?: ScenarioValidation; error?: string;
}
interface Job { view: JobView; draft: ScenarioDraft; controller: AbortController; timer?: ReturnType<typeof setTimeout>; record?: GenerationRecord }

/** Only proposal data lives here. This module has no simulator, command bus or planner access. */
export class ScenarioBuilderService {
  private jobs = new Map<string, Job>();
  private active?: Job;
  constructor(readonly registry: ScenarioRegistry, private provider: ScenarioProvider | undefined,
    private getSession: () => string, private timeoutMs = 120000) {}
  checkedDraft(input: unknown) {
    const parsed = ScenarioDraftSchema.safeParse(input);
    if (!parsed.success) throw new BuilderError("Invalid draft: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const draft = parsed.data;
    const { scenario: base, hash } = this.registry.base(draft.baseId);
    if (hash !== draft.baseHash) throw new BuilderError("Base scenario changed. Load a new draft.", 409);
    return { draft, base };
  }
  validate(input: unknown) { const { draft, base } = this.checkedDraft(input); return validateScenarioDraft(base, draft); }
  start(input: unknown, instruction: unknown): JobView {
    if (!this.provider) throw new BuilderError("AI generation is disabled or misconfigured on the server. Manual editing is available.", 503);
    if (this.active) throw new BuilderError("Another generation is running. Cancel it or wait.", 409);
    if (typeof instruction !== "string" || !instruction.trim() || instruction.length > 8000) throw new BuilderError("Enter a request of 1–8000 characters.");
    const { draft, base } = this.checkedDraft(input);
    // Current events may need replacing; settings and all output are validated separately.
    const settingsCheck = validateScenarioDraft(base, { ...draft, events: [] });
    if (settingsCheck.errors.length) throw new BuilderError(settingsCheck.errors.map((e) => e.message).join("; "));
    const view: JobView = { id: randomUUID(), session: this.getSession(), draftId: draft.id, revision: draft.revision,
      fingerprint: hashDocument(draft), status: "running" };
    const job: Job = { view, draft: structuredClone(draft), controller: new AbortController() };
    this.jobs.set(view.id, job); this.active = job;
    while (this.jobs.size > 50) this.jobs.delete(this.jobs.keys().next().value!);
    job.timer = setTimeout(() => this.stop(job, "timed-out", "Generation timed out. Your draft is unchanged."), this.timeoutMs);
    const provider = this.provider;
    void Promise.resolve().then(() => provider.generate({ base: structuredClone(base), draft: structuredClone(draft), instruction }, job.controller.signal))
      .then((result) => {
        if (view.status !== "running" || view.session !== this.getSession()) return;
        const parsed = GenerationOutputSchema.safeParse({ events: result.events, explanation: result.explanation });
        if (!parsed.success) throw new BuilderError("Provider returned invalid structured output. Your draft is unchanged.");
        view.proposal = parsed.data;
        view.validation = validateScenarioDraft(base, { ...draft, events: parsed.data.events });
        job.record = { provider: provider.name, ...(result.model ? { model: result.model } : {}), at: new Date().toISOString(),
          prompt: instruction, explanation: result.explanation, eventsHash: hashDocument(result.events) };
        view.status = "ready";
      }).catch((error) => {
        if (view.status !== "running") return;
        view.status = "failed";
        // SDK exceptions can contain request headers. Return only our controlled messages.
        view.error = error instanceof BuilderError ? error.message : "Generation failed. Check the selected SDK, credentials and model on the server. No fallback was attempted.";
      }).finally(() => { clearTimeout(job.timer); if (this.active === job) this.active = undefined; });
    return structuredClone(view);
  }
  private job(id: string) {
    const job = this.jobs.get(id);
    if (!job || job.view.session !== this.getSession()) throw new BuilderError("Generation expired or belongs to a previous session.", 404);
    return job;
  }
  get(id: string) { return structuredClone(this.job(id).view); }
  cancel(id: string) { const job = this.job(id); this.stop(job, "cancelled", "Generation cancelled."); return structuredClone(job.view); }
  private stop(job: Job, state: "cancelled" | "timed-out", reason: string) {
    if (job.view.status !== "running") return;
    job.view.status = state; job.view.error = reason; job.controller.abort(); clearTimeout(job.timer);
    // Keep the single slot until the SDK has stopped, even when it ignores cancellation.
  }
  invalidateSession() {
    if (this.active) this.stop(this.active, "cancelled", "Exercise session changed.");
    this.jobs.clear();
  }
  close() { this.invalidateSession(); }
  save(input: unknown, generationIds: unknown) {
    const { draft, base } = this.checkedDraft(input);
    const validation = validateScenarioDraft(base, draft);
    if (validation.errors.length) throw new BuilderError("Resolve validation errors before saving.");
    if (!Array.isArray(generationIds) || generationIds.length > 50 || generationIds.some((id) => typeof id !== "string")) throw new BuilderError("Invalid generation history");
    const generations = [...new Set(generationIds)].map((id) => {
      const job = this.job(id);
      if (job.view.status !== "ready" || !job.record || job.draft.id !== draft.id || job.draft.baseHash !== draft.baseHash)
        throw new BuilderError("Generation history does not match this draft.");
      return job.record;
    });
    return this.registry.save(base, draft, generations, validation);
  }
}
