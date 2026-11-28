import { test } from "node:test";
import assert from "node:assert/strict";
import type { Proposal } from "@shepherd/shared";
import { decisionCounts } from "../src/decisionCounts";

test("scoreboard includes accepted and rejected group outcomes as operator decisions", () => {
  const proposals = [{ changes: [{ decidedBy: "operator" }, { decidedBy: "shepherd" }, {}] }] as Proposal[];
  assert.deepEqual(decisionCounts(proposals, 2), { total: 4, byOperator: 3, byShepherd: 1 });
  assert.deepEqual(decisionCounts(proposals), { total: 2, byOperator: 1, byShepherd: 1 });
});
