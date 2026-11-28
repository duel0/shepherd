import { mkdir, readdir, readFile, rename, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AfterActionSnapshot } from "./after-action";

const sessionPattern = /^[a-zA-Z0-9-]{1,80}$/;
/** Each session is an atomic JSON snapshot; a failed write cannot replace a good archive. */
export class ReviewStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  save(snapshot: AfterActionSnapshot): Promise<void> {
    if (!sessionPattern.test(snapshot.session)) return Promise.reject(new Error("Invalid review session"));
    const payload = JSON.stringify(snapshot);
    const operation = this.queue.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true });
      const target = join(this.directory, `${snapshot.session}.json`);
      await writeFile(`${target}.tmp`, payload, "utf8");
      await rename(`${target}.tmp`, target);
    });
    this.queue = operation;
    return operation;
  }
  async load(session: string): Promise<AfterActionSnapshot | null> {
    if (!sessionPattern.test(session)) return null;
    await this.queue.catch(() => {});
    try {
      const value = JSON.parse(await readFile(join(this.directory, `${session}.json`), "utf8")) as AfterActionSnapshot;
      if (value.schema !== "shepherd.after-action/v1" || value.session !== session || !Array.isArray(value.entries)) throw new Error("Invalid saved review");
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async list() {
    await this.queue.catch(() => {});
    let files: string[];
    try { files = await readdir(this.directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const sorted = await Promise.all(files.filter((f) => f.endsWith(".json") && sessionPattern.test(f.slice(0, -5))).map(async (file) => ({ file, mtime: (await stat(join(this.directory, file))).mtimeMs })));
    const result = [];
    for (const { file } of sorted.sort((a, b) => b.mtime - a.mtime).slice(0, 100)) {
      const review = await this.load(file.slice(0, -5));
      if (review) result.push({ session: review.session, scenario: review.scenario, t: review.t, summary: review.summary });
    }
    return result;
  }
  async flush() { await this.queue; }
}
