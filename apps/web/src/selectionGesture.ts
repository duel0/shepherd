/** MapboxOverlay wraps the native pointer as srcEvent.originalEvent. React/list clicks are direct. */
export function selectionGesture(event: unknown): { additive: boolean; secondary: boolean } {
  let source = event;
  const seen = new Set<object>();
  while (source && typeof source === "object" && !seen.has(source)) {
    seen.add(source);
    const wrapper = source as { originalEvent?: unknown; srcEvent?: unknown };
    const next = wrapper.originalEvent ?? wrapper.srcEvent;
    if (!next || typeof next !== "object") break;
    source = next;
  }
  const pointer = (source ?? {}) as { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; button?: number };
  return { additive: !!(pointer.ctrlKey || pointer.metaKey || pointer.shiftKey), secondary: pointer.button === 2 };
}
