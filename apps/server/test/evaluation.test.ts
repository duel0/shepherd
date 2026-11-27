import { test } from "node:test";
import assert from "node:assert/strict";
import { exhaustiveReference, scoreAssignment, validateMetrics, sameOutcome, median, markdownTable, type ScenarioMetrics } from "../src/integration/evaluation";

test("independent exhaustive reference finds the scarce-vehicle assignment that greedy misses", () => {
  const options = [[{ vehicle: "A", feasible: true, cost: 10 }, { vehicle: "B", feasible: true, cost: 12 }], [{ vehicle: "A", feasible: true, cost: 20 }]];
  const result = exhaustiveReference(options, [[20000], [5000]]);
  assert.deepEqual(result.choice, [1, 0]); assert.deepEqual(result.score, [32]);
  assert.deepEqual(scoreAssignment(options, [[20000], [5000]], result.choice), [32]);
  assert.throws(() => scoreAssignment(options, [[20000], [5000]], [0, 0]), /duplicate/);
});

test("reference prioritizes deadlines and rejects unbounded or invalid inputs", () => {
  const options = [[{ vehicle: "A", feasible: true, cost: 1, vec: [1, 0, 1] }, { vehicle: "B", feasible: true, cost: 100, vec: [0, 0, 100] }]];
  assert.deepEqual(exhaustiveReference(options, [[1, 100, 20000]]).choice, [1]);
  assert.throws(() => exhaustiveReference(new Array(8).fill([]), new Array(8).fill([0])), /limited/);
  assert.throws(() => exhaustiveReference(options, [[0]]), /Invalid/);
  assert.throws(() => scoreAssignment(options, [[1, 100, 20000]], [99]), /Infeasible/);
});

test("outcome repeatability excludes timing but catches changed mission results", () => {
  const metrics: ScenarioMetrics = { scenario: "s", set: "evaluation", strategy: "optimal", authority: "ask-all", deliveriesDone: 2, deliveriesTotal: 3, deadlinesMet: 1, deadlinesMissed: 1, primaryMet: 1, primaryMissed: 0, valueDelivered: 100, energyUsed: 1.5, reassignments: 2, strandedVehicles: 0, plans: 4, computeMs: 5 };
  validateMetrics(metrics);
  assert.equal(sameOutcome(metrics, { ...metrics, computeMs: 50 }), true);
  assert.equal(sameOutcome(metrics, { ...metrics, primaryMissed: 1 }), false);
  assert.throws(() => validateMetrics({ ...metrics, energyUsed: NaN }), /Invalid/);
  assert.throws(() => validateMetrics({ ...metrics, deliveriesDone: 4 }), /Inconsistent/);
  assert.equal(median([5, 1, 3, 9]), 4);
  assert.throws(() => median([]));
  assert.match(markdownTable(["Name"], [["a|b\nc"]]), /a\\\|b c/);
});
