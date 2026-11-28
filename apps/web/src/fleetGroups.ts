// Fleet list by exception, shared by SHEPHERD's fleet panel and the Injector Engine: vehicles that need attention
// first (most serious first), then everyone else grouped by type. Groups larger than OPEN_MAX start collapsed, so
// the list stays readable with 200 vehicles.
import type { VehicleState } from "@shepherd/shared";

export const OPEN_MAX = 12;

export const TYPE_GROUPS: { key: string; title: string; match: (v: { type: string }) => boolean }[] = [
  { key: "ugv", title: "UGV · resupply", match: (v) => v.type === "ugv.tracked" },
  { key: "uav", title: "UAV · reconnaissance", match: (v) => v.type === "uav.vtol" },
  { key: "relay", title: "Relay", match: (v) => v.type === "uav.multirotor" },
  { key: "usv", title: "USV · surface", match: (v) => v.type === "usv.surface" },
];

/** Why a vehicle needs the operator's attention, most serious first; null when it is fine. */
export function attention(v: VehicleState): { rank: number; why: string } | null {
  if (!v.contact) return { rank: 0, why: "no contact" };
  if (v.status === "stranded" || v.status === "down") return { rank: 1, why: v.status === "down" ? "forced landing" : "stranded" };
  if (v.faults.length) return { rank: 2, why: `${v.faults.join(", ")} fault` };
  if (v.energy < 0.2) return { rank: 3, why: "battery critical" };
  if (v.status === "lost-link") return { rank: 4, why: "lost link" };
  if (v.energy < 0.3) return { rank: 5, why: "battery low" };
  return null;
}

export function byException<T extends { id: string; type: string }>(vehicles: T[], need: (v: T) => { rank: number; why: string } | null) {
  const flagged = vehicles.map((v) => ({ v, a: need(v) })).filter((x): x is { v: T; a: { rank: number; why: string } } => !!x.a)
    .sort((a, b) => a.a.rank - b.a.rank || a.v.id.localeCompare(b.v.id, undefined, { numeric: true }));
  const out = new Set(flagged.map((x) => x.v.id));
  const groups = TYPE_GROUPS.map((g) => ({ ...g, all: vehicles.filter(g.match), rest: vehicles.filter((v) => g.match(v) && !out.has(v.id)) }))
    .filter((g) => g.all.length);
  return { flagged, groups };
}
