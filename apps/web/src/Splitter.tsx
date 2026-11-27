// Draggable dividers for the left (fleet) and right (plan/vehicle) panels.
// Widths live in CSS variables on .main, so dragging never re-renders React;
// they are clamped so the map always keeps room, and remembered per browser.
import { useEffect, useRef } from "react";

export type Side = "left" | "right";

const DEFAULTS: Record<Side, number> = { left: 300, right: 360 };
const LIMITS: Record<Side, [number, number]> = { left: [220, 520], right: [300, 640] };
const MIN_MAP = 380;
const VAR: Record<Side, string> = { left: "--fleet-w", right: "--right-w" };
const KEY = (s: Side) => `shepherd.panel.${s}`;

function load(side: Side): number {
  try {
    const v = Number(localStorage.getItem(KEY(side)));
    return Number.isFinite(v) && v > 0 ? v : DEFAULTS[side];
  } catch {
    return DEFAULTS[side];
  }
}
function save(side: Side, w: number) {
  try { localStorage.setItem(KEY(side), String(Math.round(w))); } catch { /* private mode: fine */ }
}

/** Largest width this panel may take right now without squeezing the map below MIN_MAP. */
function clamp(main: HTMLElement, side: Side, w: number): number {
  const other: Side = side === "left" ? "right" : "left";
  const otherW = parseFloat(getComputedStyle(main).getPropertyValue(VAR[other])) || DEFAULTS[other];
  const [lo, hi] = LIMITS[side];
  const room = main.clientWidth - otherW - MIN_MAP;
  return Math.round(Math.max(lo, Math.min(hi, room, w)));
}

/** Apply stored widths, and keep them valid when the window is resized. */
export function usePanelWidths(main: React.RefObject<HTMLDivElement>) {
  useEffect(() => {
    const el = main.current;
    if (!el) return;
    const apply = () => {
      for (const side of ["left", "right"] as Side[]) el.style.setProperty(VAR[side], `${clamp(el, side, load(side))}px`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [main]);
}

export function Splitter({ side, main }: { side: Side; main: React.RefObject<HTMLDivElement> }) {
  const drag = useRef<{ startX: number; startW: number } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = main.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startW: parseFloat(getComputedStyle(el).getPropertyValue(VAR[side])) || DEFAULTS[side] };
    document.body.classList.add("resizing");
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = main.current, d = drag.current;
    if (!el || !d) return;
    const dx = e.clientX - d.startX;
    const w = clamp(el, side, side === "left" ? d.startW + dx : d.startW - dx);
    el.style.setProperty(VAR[side], `${w}px`);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = main.current;
    if (!drag.current || !el) return;
    drag.current = null;
    document.body.classList.remove("resizing");
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    save(side, parseFloat(getComputedStyle(el).getPropertyValue(VAR[side])));
  };
  const reset = () => {
    const el = main.current;
    if (!el) return;
    const w = clamp(el, side, DEFAULTS[side]);
    el.style.setProperty(VAR[side], `${w}px`);
    save(side, w);
  };
  const nudge = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = main.current;
    if (!el || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const cur = parseFloat(getComputedStyle(el).getPropertyValue(VAR[side])) || DEFAULTS[side];
    const step = (e.key === "ArrowRight" ? 1 : -1) * (side === "left" ? 1 : -1) * (e.shiftKey ? 60 : 20);
    const w = clamp(el, side, cur + step);
    el.style.setProperty(VAR[side], `${w}px`);
    save(side, w);
  };

  return (
    <div
      className={`splitter splitter-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "Resize fleet panel" : "Resize side panel"}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={reset}
      onKeyDown={nudge}
    />
  );
}
