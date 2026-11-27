import { Worker } from "node:worker_threads";
import type { PlannerRequest, PlannerReply } from "./planner-protocol";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const errorOf = (value: unknown) => value instanceof Error ? value : new Error(String(value));

/** Validate the internal reply envelope before it can settle a job/checkpoint.
 * Command feasibility remains the dispatcher's responsibility.
 */
function replyEnvelope(value: Record<string, unknown>): value is Record<string, unknown> & PlannerReply {
  const plan = value.plan;
  return record(plan) && [plan.tasks, plan.proposals, plan.constraints, plan.zones].every(Array.isArray)
    && (plan.nextScriptT === null || (typeof plan.nextScriptT === "number" && Number.isFinite(plan.nextScriptT)))
    && Array.isArray(value.events) && value.events.every((event) => record(event) && typeof event.vehicle === "string" && typeof event.text === "string")
    && Array.isArray(value.intents) && value.intents.every((intent) => record(intent) && typeof intent.vehicle === "string"
      && ["rtb", "assign", "relay", "recon", "recovery", "search", "queue"].includes(String(intent.kind)))
    && "checkpoint" in value;
}

/** One job at a time; failures never fall back to blocking the monitoring thread. */
export class PlannerHost {
  private worker: Worker | null = null;
  private sequence = 0;
  private pending: { id: number; resolve: (reply: PlannerReply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private saved: unknown;
  constructor(private timeoutMs = 5_000, private entry = new URL("./planner-worker-entry.mjs", import.meta.url)) {}

  request(input: Omit<PlannerRequest, "id" | "checkpoint">): Promise<PlannerReply> {
    if (this.pending) return Promise.reject(new Error("Planner is busy"));
    let checkpoint: unknown;
    if (!this.worker) {
      // Explicit tsx registration works in worker threads without inheriting watch mode.
      try { this.worker = new Worker(this.entry); }
      catch (error) { return Promise.reject(errorOf(error)); }
      const worker = this.worker;
      checkpoint = this.saved;
      this.worker.on("message", (reply: unknown) => {
        if (this.worker !== worker || !this.pending) return;
        if (!record(reply) || !Number.isInteger(reply.id)) { this.fail(new Error("Invalid planner reply envelope")); return; }
        if (reply.id !== this.pending.id) return;
        if (!replyEnvelope(reply)) { this.fail(new Error("Invalid planner reply envelope")); return; }
        const job = this.pending;
        this.pending = null;
        clearTimeout(job.timer);
        this.saved = reply.checkpoint;
        job.resolve(reply);
      });
      worker.on("error", (error) => { if (this.worker === worker) this.fail(error); });
      worker.on("exit", (code) => { if (this.worker === worker) this.fail(new Error(`Planner stopped (${code})`)); });
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error("Planner timed out; monitoring remains active")), this.timeoutMs);
      this.pending = { id, resolve, reject, timer };
      try { this.worker!.postMessage({ ...input, id, checkpoint } satisfies PlannerRequest); }
      catch (error) { this.fail(errorOf(error)); }
    });
  }

  private fail(error: Error) {
    const worker = this.worker;
    this.worker = null;
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.reject(error); this.pending = null; }
    void worker?.terminate();
  }
  close() { this.fail(new Error("Planner stopped")); }
}
