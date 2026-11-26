import { Worker } from "node:worker_threads";
import type { PlannerRequest, PlannerReply } from "./planner-protocol";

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
      this.worker = new Worker(this.entry);
      const worker = this.worker;
      checkpoint = this.saved;
      this.worker.on("message", (reply: PlannerReply) => {
        if (!this.pending || reply.id !== this.pending.id) return;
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
      this.worker!.postMessage({ ...input, id, checkpoint } satisfies PlannerRequest);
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
