import { test } from "node:test";
import assert from "node:assert/strict";
import { controllable, mine } from "../src/coordination";
import type { CoordinationState } from "@shepherd/shared";

test("my fleet includes lent and received vehicles, while commands allow only the current controller", () => {
  const state = { controls: [
    { vehicle: "owned", owner: "a", controller: "a", revision: 0 },
    { vehicle: "lent", owner: "a", controller: "b", revision: 1 },
    { vehicle: "received", owner: "b", controller: "a", revision: 1 },
    { vehicle: "external", owner: "b", controller: "b", revision: 0 },
  ] } as CoordinationState;
  assert.deepEqual(["owned", "lent", "received", "external"].filter((v) => mine(state, "a", v)), ["owned", "lent", "received"]);
  assert.equal(controllable(state, "a", "lent"), false); assert.equal(controllable(state, "a", "received"), true);
  assert.equal(controllable(state, null, "owned"), false); assert.equal(mine(undefined, null, "any"), true);
});
