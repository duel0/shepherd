import type { Change, LonLat, PlanState, VehicleState, VehicleType } from "@shepherd/shared";

export interface CotSnapshot { session: string; t: number; vehicles: VehicleState[]; plan: PlanState }

/** CoT affiliation/dimension mapping corresponding to the operator's APP-6 symbols.
 * Exact glyph rendering remains a receiving-client acceptance check.
 */
export const COT_TYPES: Record<VehicleType, string> = {
  "ugv.tracked": "a-f-G-E-V-U",
  "uav.vtol": "a-f-A-M-F-Q",
  "uav.multirotor": "a-f-A-M-F-Q",
  "usv.surface": "a-f-S",
};
export const xml = (value: unknown) => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const iso = (ms: number) => new Date(ms).toISOString();
const validPoint = (p: LonLat) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

function event(uid: string, type: string, pos: LonLat, observedAt: number, ttlMs: number, detail: string) {
  // The simulator supplies MSL altitude, not WGS84 ellipsoid height. CoT's unknown
  // sentinel avoids relabelling MSL as HAE or claiming unsupported accuracy.
  return `<event version="2.0" uid="${xml(uid)}" type="${type}" how="m-g" time="${iso(observedAt)}" start="${iso(observedAt)}" stale="${iso(observedAt + ttlMs)}">`
    + `<point lat="${pos[1]}" lon="${pos[0]}" hae="9999999" ce="9999999" le="9999999"/><detail>${detail}</detail></event>`;
}

/** Route checkpoints per CoT route. Road routes have hundreds of vertices; ~120 bytes per checkpoint × 50 keeps one
 * route under 9 KB, because macOS caps UDP datagrams at 9,216 bytes by default (larger sends fail with EMSGSIZE). */
const MAX_ROUTE_POINTS = 50;
/** Evenly spaced subset of a path, always keeping the first and last point. */
export function thin(path: LonLat[], max: number): LonLat[] {
  if (path.length <= max) return path;
  return Array.from({ length: max }, (_, i) => path[Math.round((i * (path.length - 1)) / (max - 1))]);
}

/** Read-only projection. It has no simulation reference or command interface. */
export class CotFeed {
  private session = "";
  private observedAt = new Map<string, number>();
  constructor(private ttlMs = 60_000) {}

  build(snapshot: CotSnapshot, now = Date.now()): string[] {
    if (this.session !== snapshot.session) { this.session = snapshot.session; this.observedAt.clear(); }
    const events: string[] = [];
    const prefix = `SHEPHERD-${snapshot.session}`;
    for (const v of snapshot.vehicles) {
      if (!validPoint(v.pos)) continue;
      // A lost unit keeps its last wall-clock observation time. Republishing its
      // LKP must never refresh its age/expiry merely because the feed is alive.
      const ageS = Math.max(0, snapshot.t - v.lastContact);
      const observed = v.contact ? now : this.observedAt.get(v.id) ?? now - ageS * 1000;
      this.observedAt.set(v.id, observed);
      const remarks = `SIMULATED · ${v.contact ? "observed" : "LAST KNOWN POSITION; no contact"} · ${v.order} · energy ${Math.round(v.energy * 100)}%`;
      events.push(event(`${prefix}-${v.id}`, COT_TYPES[v.type], v.pos, observed, this.ttlMs,
        `<contact callsign="${xml(v.id)}"/><remarks>${xml(remarks)}</remarks>`
        + (v.contact && Number.isFinite(v.hdg) && Number.isFinite(v.spd) ? `<track course="${v.hdg}" speed="${Math.max(0, v.spd) / 3.6}"/>` : "")
        + `<shepherd contact="${v.contact}" lastContactS="${v.lastContact}" simulationTimeS="${snapshot.t}"/>`));
    }
    // Only the latest approved order per vehicle can describe its current route.
    // A newer order without a path also supersedes an older delivery route.
    const latest = new Map<string, Change>();
    for (const proposal of snapshot.plan.proposals) for (const c of proposal.changes) {
      if (c.status !== "approved") continue;
      const previous = latest.get(c.vehicle);
      if (!previous || (c.decidedT ?? 0) >= (previous.decidedT ?? 0)) latest.set(c.vehicle, c);
    }
    for (const c of latest.values()) {
      if (c.execution?.state !== "confirmed" || !c.path || c.path.length < 2 || !c.path.every(validPoint)) continue;
      const uid = `${prefix}-route-${c.vehicle}`;
      const vehicleType = snapshot.vehicles.find((v) => v.id === c.vehicle)?.type;
      const method = vehicleType?.startsWith("uav") ? "Flying" : vehicleType === "usv.surface" ? "Watercraft" : "Driving";
      const path = thin(c.path, MAX_ROUTE_POINTS);
      const links = path.map((p, i) => `<link point="${p[1]},${p[0]}" type="${i === 0 || i === path.length - 1 ? "b-m-p-w" : "b-m-p-c"}" uid="${xml(`${uid}-${i}`)}" callsign="${i === 0 ? "START" : i === path.length - 1 ? "END" : ""}"/>`).join("");
      events.push(event(uid, "b-m-r", c.path[0], now, this.ttlMs,
        `<contact callsign="${xml(`${c.vehicle} approved route`)}"/><remarks>${xml(`SIMULATED · approved and accepted · ${c.title}`)}</remarks>`
        + `<link_attr color="-2115516" stroke="3" method="${method}" direction="Infil" routetype="Primary" order="Ascending Check Points"/>${links}`));
    }
    return events;
  }
}
