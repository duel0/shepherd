import { test } from "node:test";
import assert from "node:assert/strict";
import { anytimeAssignment } from "../src/integration/anytime-assignment";
import { exhaustiveReference, scoreAssignment } from "../src/integration/evaluation";

const scarce = [[{ vehicle: "A", feasible: true, cost: 10 }, { vehicle: "B", feasible: true, cost: 12 }], [{ vehicle: "A", feasible: true, cost: 20 }]];
test("zero improvement budget returns a feasible greedy incumbent without claiming optimality", () => {
  const result = anytimeAssignment(scarce, [20000, 5000], { milliseconds: 0 });
  assert.equal(result.quality, "feasible");
  assert.deepEqual(scoreAssignment(scarce, [[20000], [5000]], result.choice), [5010]);
  assert.ok(result.firstFeasibleMs >= 0);
});

test("bounded search improves the incumbent and proves the tiny optimum when exhausted", () => {
  const result = anytimeAssignment(scarce, [20000, 5000], { milliseconds: 1000 });
  assert.equal(result.quality, "proven-optimal"); assert.equal(result.cost, 32);
  assert.deepEqual(result.choice, [1, 0]);
  const cut = anytimeAssignment(scarce, [20000, 5000], { milliseconds: 1000, maxNodes: 1 });
  assert.equal(cut.quality, "best-within-budget"); assert.equal(cut.nodes, 1);
  assert.deepEqual(scoreAssignment(scarce, [[20000], [5000]], cut.choice), cut.costVec);
});

test("scalar and ranked searches agree with an independent exhaustive reference", () => {
  let seed = 17;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let sample = 0; sample < 120; sample++) {
    const ranked = sample % 2 === 0;
    const options = Array.from({ length: 3 }, () => ["A", "B", "C"].map((vehicle) => {
      const cost = Math.floor(random() * 100);
      return { vehicle, feasible: random() > 0.25, cost, ...(ranked ? { vec: [Math.floor(random() * 2), Math.floor(random() * 10), cost] } : {}) };
    }));
    const unserved = options.map(() => ranked ? [1, 100, 200] : [200]);
    const result = anytimeAssignment(options, unserved, { milliseconds: 1000 });
    assert.equal(result.quality, "proven-optimal");
    assert.deepEqual(scoreAssignment(options, unserved, result.choice), exhaustiveReference(options, unserved).score);
  }
  assert.throws(() => anytimeAssignment([], [], { milliseconds: -1 }));
  assert.throws(() => anytimeAssignment(scarce, [20000], { milliseconds: 1 }));
});
