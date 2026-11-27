// One-command comparison. Requires Francesco's runScenario/listScenarios harness.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exhaustiveReference, scoreAssignment, validateMetrics, sameOutcome, median, markdownTable, type AssignmentOption, type ScenarioMetrics } from "../apps/server/src/integration/evaluation";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`Missing value for ${name}`);
  return args[index + 1];
};
for (let i = 0; i < args.length; i += 2) if (!["--harness", "--set", "--repetitions", "--output"].includes(args[i])) throw new Error(`Unknown option ${args[i]}`);
const harnessUrl = pathToFileURL(resolve(option("--harness", "apps/server/test/harness.ts")));
const set = option("--set", "evaluation");
if (!["evaluation", "tuning", "all"].includes(set)) throw new Error("--set must be evaluation, tuning or all");
const repetitions = Number(option("--repetitions", "1"));
if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 10) throw new Error("--repetitions must be 1–10");
const output = option("--output", "");
const harness = await import(harnessUrl.href);
if (typeof harness.runScenario !== "function" || typeof harness.listScenarios !== "function") {
  throw new Error("Evaluation harness not integrated yet. Use --harness <checkout>/apps/server/test/harness.ts for Francesco's evaluation branch.");
}
const engineUrl = new URL("../src/planner.ts", harnessUrl);
const engine = await import(engineUrl.href);
if (typeof engine.greedyChoice !== "function" || typeof engine.priorityRuleChoice !== "function") throw new Error("The harness needs the ranked planner and its baseline strategies");
const root = fileURLToPath(new URL("../../../", harnessUrl));
const scenarios = (harness.listScenarios() as { file: string; set: string }[])
  .filter((scenario) => set === "all" || scenario.set === set).sort((a, b) => a.file.localeCompare(b.file));
if (!scenarios.length) throw new Error("No scenarios selected");

// Fingerprint both simulation inputs and implementation, so numbers have provenance.
const files: string[] = [];
const collect = (path: string, extension: string) => {
  for (const entry of readdirSync(resolve(root, path), { withFileTypes: true })) {
    const child = `${path}/${entry.name}`;
    if (entry.isDirectory()) collect(child, extension);
    else if (entry.name.endsWith(extension)) files.push(child);
  }
};
for (const path of ["apps/server/src", "packages/shared/src"]) collect(path, ".ts");
for (const path of ["data/scenarios", "data/water", "data/graphics"]) collect(path, ".json");
collect("data/dem", ".png");
files.push("data/roads.json", "apps/server/test/harness.ts");
const hash = createHash("sha256");
for (const path of files.sort()) { hash.update(path); hash.update("\0"); hash.update(readFileSync(resolve(root, path))); hash.update("\0"); }

const rows: { metrics: ScenarioMetrics; reportedComputeMs: number[]; wallMs: number[] }[] = [];
for (const scenario of scenarios) for (const strategy of ["priority-rule", "greedy", "optimal"]) {
  const samples: ScenarioMetrics[] = [], wallMs: number[] = [];
  for (let sample = 0; sample < repetitions; sample++) {
    console.error(`Evaluating ${scenario.file} / ${strategy} (${sample + 1}/${repetitions})`);
    const start = performance.now();
    const metrics = harness.runScenario(scenario.file, { strategy, authority: "ask-all", checks: true }) as ScenarioMetrics;
    wallMs.push(performance.now() - start);
    validateMetrics(metrics);
    assert.equal(metrics.scenario, scenario.file); assert.equal(metrics.strategy, strategy); assert.equal(metrics.set, scenario.set);
    assert.equal(metrics.authority, "ask-all");
    if (samples.length && !sameOutcome(samples[0], metrics)) throw new Error(`Non-repeatable outcome: ${scenario.file}/${strategy}`);
    samples.push(metrics);
  }
  rows.push({ metrics: samples[0], reportedComputeMs: samples.map((m) => m.computeMs), wallMs });
}

const candidate = (vehicle: string, cost: number, missed = 0): AssignmentOption => ({ vehicle, feasible: true, cost, vec: [missed, 0, cost], etaS: cost * 60 });
const cases = [
  { name: "scarce vehicle", priority: [1, 2], options: [[candidate("A", 10), candidate("B", 12)], [candidate("A", 20)]], unserved: [[1, 100, 20000], [0, 40, 5000]] },
  { name: "deadline versus cheap late plan", priority: [1, 2], options: [[candidate("A", 1, 1), candidate("B", 100)], [candidate("A", 2), candidate("B", 3)]], unserved: [[1, 100, 20000], [0, 40, 5000]] },
];
const tiny = cases.map((problem) => {
  const options = problem.options.map((os) => os.map((o) => ({ ...o, value: "", note: "", run: () => {} })));
  const ranked = engine.branchAndBound(options, problem.unserved);
  const reference = exhaustiveReference(options, problem.unserved);
  assert.deepEqual(scoreAssignment(options, problem.unserved, ranked.choice), reference.score, "ranked solver must match independent exhaustive reference");
  const scalar = options.map((os) => os.map(({ vec: _vec, ...o }) => o));
  const picks = [
    ["priority-rule", engine.priorityRuleChoice(options, problem.priority).choice],
    ["greedy", engine.greedyChoice(options, problem.unserved).choice],
    ["cost-only optimum", engine.branchAndBound(scalar, problem.unserved.map((u) => u[2])).choice],
    ["ranked planner", ranked.choice],
    ["exhaustive reference", reference.choice],
  ] as [string, number[]][];
  return { name: problem.name, referenceLeaves: reference.leaves, results: picks.map(([strategy, choice]) => ({ strategy, choice, score: scoreAssignment(options, problem.unserved, choice) })) };
});
assert.ok(tiny[0].results.find((r) => r.strategy === "greedy")!.score[2] > tiny[0].results.find((r) => r.strategy === "ranked planner")!.score[2], "stress case must distinguish greedy from the optimum");

const report = {
  schema: "shepherd.evaluation/v1", harness: "apps/server/test/harness.ts", inputAndEngineSha256: hash.digest("hex"), set, repetitions,
  conditions: "Same scenario data, scripted disturbances, ask-all authority and immediate approval policy. Strategies lead to different subsequent observations through their own actions.",
  isolationCaveat: "These are in-process harness runs. The harness constructs the planner on the authoritative Simulation, unlike the live worker mirror. Results do not establish observed-only isolation or live-path equivalence.",
  timingCaveat: "Reported compute time sums proposal solveMs. The current harness planner also runs branch and bound for baseline strategies. These timings do not establish isolated solver speed or live worker latency.",
  rows, tiny,
};
const mainTable = markdownTable(["Scenario", "Strategy", "Primary met/missed", "Deliveries", "Deadlines met/missed", "Energy (batteries)", "Reassignments", "Reported compute ms"], rows.map(({ metrics: m, reportedComputeMs }) => [m.scenario, m.strategy, `${m.primaryMet}/${m.primaryMissed}`, `${m.deliveriesDone}/${m.deliveriesTotal}`, `${m.deadlinesMet}/${m.deadlinesMissed}`, m.energyUsed, m.reassignments, median(reportedComputeMs).toFixed(1)]));
console.log(mainTable);
const tinyTables: string[] = [];
for (const problem of tiny) {
  const table = `Tiny assignment: ${problem.name} (${problem.referenceLeaves} exhaustive feasible leaves)\n\n`
    + markdownTable(["Strategy", "Primary missed", "Value lost", "Cost"], problem.results.map((r) => [r.strategy, ...r.score]));
  tinyTables.push(table);
  console.log(`\n${table}`);
}
console.log(`\n${report.timingCaveat}`);
console.log(report.isolationCaveat);
if (output) {
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(resolve(output), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(resolve(output).replace(/\.json$/, "") + ".md", `${mainTable}\n\n${tinyTables.join("\n\n")}\n\n${report.conditions}\n\n${report.timingCaveat}\n\n${report.isolationCaveat}\n`);
}
