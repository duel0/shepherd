import { writeFileSync } from "node:fs";
import { createWorld } from "../apps/server/src/world";
import { compareObservedFrame } from "../apps/server/src/integration/observed-evaluation";
import { markdownTable } from "../apps/server/src/integration/evaluation";

const captures = [];
// Independent captures along the unapproved scripted trajectory: no strategy is
// allowed to change the observations supplied to another strategy.
for (const t of [1200, 1380, 1620]) {
  const { sim } = createWorld();
  sim.seek(t);
  console.error(`Comparing observed frame at t=${t}`);
  captures.push(await compareObservedFrame(sim.observedFrame()));
}
// Same scarce two-request situation as the real-road-network slide, captured only
// after reports arrive. All five production-worker variants receive its one frame.
const { sim } = createWorld();
sim.seek(595);
sim.vehicle("ROVER-5")!.state.energy = 0.3;
sim.inject({ kind: "request", to: "PLT3-2", priority: 1, cargo: { kind: "medical", kg: 120 }, label: "medical" });
sim.inject({ kind: "request", to: "COY2", priority: 2, cargo: { kind: "ammo", kg: 400 }, label: "ammo" });
sim.seek(605);
const stress = await compareObservedFrame(sim.observedFrame());
captures.push(stress);
const caveat = "Frozen observed frames; proposed assignments and objective values are predictions, not completed missions. Cost-only uses the current vehicle model with the older objective, not a historical engine. Worker time includes startup/routing and is not isolated solver time. No comparison commands are executed.";
const table = markdownTable(["Frame t", "Strategy", "Proposed tasks", "Predicted primary missed", "Predicted value lost", "Cost", "Proof", "Worker ms"],
  captures.flatMap((capture) => capture.rows.map((row) => [capture.t, row.strategy, row.proposedTasks, row.objective?.deadlinesMissed ?? "—", row.objective?.valueLost ?? "—", row.objective?.cost ?? "—", row.quality, row.workerMs.toFixed(1)])));
console.log(table); console.log(`\n${caveat}`);
const output = process.argv[2];
if (output) {
  writeFileSync(output, JSON.stringify({ schema: "shepherd.observed-evaluation/v1", caveat, captures }, null, 2) + "\n");
  writeFileSync(output.replace(/\.json$/, "") + ".md", `${table}\n\n${caveat}\n`);
}
