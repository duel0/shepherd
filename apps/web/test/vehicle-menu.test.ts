import { test } from "node:test";
import assert from "node:assert/strict";
import { menuMatchesSelection, placeVehicleMenu, type VehicleMenuContext } from "../src/vehicleMenu";

test("vehicle menu tracks the projected vehicle rather than its original click position", () => {
  const size = { width: 210, height: 180 };
  const original = placeVehicleMenu({ x: 100, y: 100, width: 800, height: 600 }, size);
  const moved = placeVehicleMenu({ x: 180, y: 130, width: 800, height: 600 }, size);
  assert.equal(moved.left - original.left, 80);
  assert.equal(moved.top - original.top, 30);
  assert.ok(original.left > 100 && original.top > 100);
});

test("menu flips near the vehicle and remains inside resized map boundaries", () => {
  const size = { width: 210, height: 180 };
  const edge = placeVehicleMenu({ x: 790, y: 590, width: 800, height: 600 }, size);
  assert.ok(edge.left + size.width < 790);
  assert.ok(edge.top + size.height < 590);
  const narrow = placeVehicleMenu({ x: 250, y: 190, width: 300, height: 230 }, size);
  assert.ok(narrow.left >= 8 && narrow.left + size.width <= 292);
  assert.ok(narrow.top >= 8 && narrow.top + size.height <= 222);
});

test("clicking another vehicle, changing a group or resetting invalidates the previous menu", () => {
  const context: VehicleMenuContext = { vehicle: "HAWK-2", selectedIds: ["HAWK-2", "ROVER-1"], session: "first" };
  assert.equal(menuMatchesSelection(context, ["HAWK-2", "ROVER-1"], "first"), true);
  assert.equal(menuMatchesSelection(context, ["ROVER-3"], "first"), false);
  assert.equal(menuMatchesSelection(context, ["HAWK-2"], "first"), false);
  assert.equal(menuMatchesSelection(context, [], "first"), false);
  assert.equal(menuMatchesSelection(context, ["HAWK-2", "ROVER-1"], "second"), false);
});
