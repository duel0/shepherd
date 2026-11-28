import { test } from "node:test";
import assert from "node:assert/strict";
import { proposedActionLabel } from "../src/proposedActionLabel";

test("pending relay and return labels explicitly describe a proposal, not an active command", () => {
  const relay = proposedActionLabel({ vehicle: "HAWK-2", kind: "relay", etaS: 480 }, "03:10");
  assert.equal(relay, "PROPOSED · HAWK-2 RELAY AT 03:10");
  assert.ok(!relay.includes("RELAYING"));
  assert.equal(proposedActionLabel({ vehicle: "ROVER-4", kind: "rtb" }, "03:20"), "PROPOSED · ROVER-4 HOME AT 03:20");
});
