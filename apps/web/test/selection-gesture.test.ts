import { test } from "node:test";
import assert from "node:assert/strict";
import { selectionGesture } from "../src/selectionGesture";
import { useStore } from "../src/store";

test("Ctrl+click retains multiple vehicles through the actual MapboxOverlay event nesting", () => {
  const click = (id: string, ctrlKey: boolean) => {
    const event = { type: "click", srcEvent: { type: "click", point: { x: 10, y: 20 }, originalEvent: { button: 0, ctrlKey, metaKey: false, shiftKey: false } } };
    const gesture = selectionGesture(event);
    if (!gesture.secondary) useStore.getState().select(id, gesture.additive);
  };
  useStore.getState().select(null);
  click("ROVER-1", false); click("HAWK-2", true);
  assert.deepEqual(useStore.getState().selectedIds, ["ROVER-1", "HAWK-2"]);
  click("RELAY-1", true);
  assert.deepEqual(useStore.getState().selectedIds, ["ROVER-1", "HAWK-2", "RELAY-1"]);
  click("HAWK-2", true);
  assert.deepEqual(useStore.getState().selectedIds, ["ROVER-1", "RELAY-1"]);
  click("ROVER-3", false);
  assert.deepEqual(useStore.getState().selectedIds, ["ROVER-3"]);
  useStore.getState().select(null);
});

test("direct list clicks, Cmd/Shift and wrapped right-clicks preserve their modifiers", () => {
  assert.deepEqual(selectionGesture({ button: 0, ctrlKey: true }), { additive: true, secondary: false });
  assert.equal(selectionGesture({ srcEvent: { originalEvent: { metaKey: true } } }).additive, true);
  assert.equal(selectionGesture({ shiftKey: true }).additive, true);
  assert.deepEqual(selectionGesture({ srcEvent: { originalEvent: { button: 2, ctrlKey: true } } }), { additive: true, secondary: true });
  assert.deepEqual(selectionGesture(undefined), { additive: false, secondary: false });
});
