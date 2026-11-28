import type { Change } from "@shepherd/shared";

/** Pending route labels describe a conditional plan, never an accepted vehicle order. */
export function proposedActionLabel(change: Pick<Change, "vehicle" | "kind" | "etaS">, arrival: string, timing = "") {
  const action = change.kind === "relay" ? "RELAY AT" : change.kind === "rtb" ? "HOME AT" : "ARRIVES";
  return `PROPOSED · ${change.vehicle} ${action}${arrival ? ` ${arrival}` : ""}${timing}`;
}
