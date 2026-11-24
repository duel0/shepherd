// Domain-specific instruments: inclinometer (ground), heel/trim (sea), radar scope (sea),
// terrain profile (air). All plain SVG.
import { bearingDeg, haversineM, type LonLat, type VehicleState } from "@shepherd/shared";
import type { Sample } from "./store";

const SHAPES = {
  // Side views, nose to the right, centred on (40, 40).
  ugvSide: "M18 36 h44 l4 6 v5 h-52 v-5 z M20 47 a3 3 0 1 0 0.01 0 M30 47 a3 3 0 1 0 0.01 0 M40 47 a3 3 0 1 0 0.01 0 M50 47 a3 3 0 1 0 0.01 0 M60 47 a3 3 0 1 0 0.01 0 M28 30 h20 v6 h-20 z",
  // Rear views, centred.
  ugvRear: "M24 34 h32 v8 h-32 z M20 38 h8 v12 h-8 z M52 38 h8 v12 h-8 z M36 28 h8 v6 h-8 z",
  boatSide: "M14 40 h46 q8 0 12 -6 l-2 10 q-2 6 -10 6 h-44 z M34 34 v-12 h3 v12 z M24 36 h18 v4 h-18 z",
  boatRear: "M24 40 h32 l-6 10 h-20 z M38 40 v-16 h4 v16 z M33 26 h14 v3 h-14 z",
};

/** Circular dial with a silhouette rotated by `angle` and a red zone beyond ±limit. */
export function TiltDial({ angle, limit, shape, label, rot }: {
  angle: number; limit: number; shape: keyof typeof SHAPES; label: string; rot?: number;
}) {
  const ticks = [-40, -30, -20, -10, 0, 10, 20, 30, 40];
  const over = Math.abs(angle) >= limit;
  const arc = (from: number, to: number) => {
    const p = (d: number) => [40 + 32 * Math.sin((d * Math.PI) / 180), 40 - 32 * Math.cos((d * Math.PI) / 180)];
    const [x1, y1] = p(from), [x2, y2] = p(to);
    return `M${x1} ${y1} A32 32 0 0 1 ${x2} ${y2}`;
  };
  return (
    <figure className="dial">
      <svg className="ring" viewBox="0 0 80 80">
        <circle cx="40" cy="40" r="32" fill="var(--bg)" stroke="var(--surface-2)" strokeWidth="1" />
        {/* limit zones (dial reads like a clock face at the top: 0° = level) */}
        <path d={arc(limit, 60)} stroke="var(--crit)" strokeWidth="3" fill="none" opacity="0.8" />
        <path d={arc(-60, -limit)} stroke="var(--crit)" strokeWidth="3" fill="none" opacity="0.8" />
        {ticks.map((d) => (
          <line key={d} x1="40" y1={d % 20 === 0 ? 6 : 8} x2="40" y2="11" stroke="var(--line)" strokeWidth="1" transform={`rotate(${d} 40 40)`} />
        ))}
        <line x1="8" y1="40" x2="72" y2="40" stroke="var(--surface-2)" strokeWidth="0.8" strokeDasharray="2 2" />
        <g transform={`rotate(${rot ?? angle} 40 40)`} style={{ transition: "transform 0.2s linear" }}>
          <path d={SHAPES[shape]} fill={over ? "var(--crit)" : "var(--text)"} opacity="0.9" />
          <line x1="40" y1="11" x2="40" y2="20" stroke="var(--accent)" strokeWidth="1.5" />
        </g>
      </svg>
      <figcaption className="mono">{label} <b className={over ? "crit" : ""}>{angle >= 0 ? "+" : ""}{angle.toFixed(1)}°</b></figcaption>
    </figure>
  );
}

/** North-up radar scope: range rings, rotating sweep and nearby contacts. */
export function RadarScope({ self, others, rangeM = 3000 }: { self: VehicleState; others: VehicleState[]; rangeM?: number }) {
  const contacts = others
    .map((o) => ({ o, d: haversineM(self.pos, o.pos), b: bearingDeg(self.pos, o.pos) }))
    .filter((c) => c.d <= rangeM);
  const xy = (b: number, d: number) => {
    const r = (d / rangeM) * 34;
    return [40 + r * Math.sin((b * Math.PI) / 180), 40 - r * Math.cos((b * Math.PI) / 180)];
  };
  return (
    <figure className="dial radar">
      <svg className="ring big" viewBox="0 0 80 80">
        <defs>
          <radialGradient id="radar-bg"><stop offset="0" stopColor="#0f2418" /><stop offset="1" stopColor="#07110b" /></radialGradient>
          <linearGradient id="sweep" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#50d477" stopOpacity="0" /><stop offset="1" stopColor="#50d477" stopOpacity="0.45" /></linearGradient>
        </defs>
        <circle cx="40" cy="40" r="35" fill="url(#radar-bg)" stroke="var(--line)" />
        {[1, 2, 3].map((i) => <circle key={i} cx="40" cy="40" r={(35 * i) / 3} fill="none" stroke="#50d47733" strokeWidth="0.5" />)}
        <line x1="40" y1="5" x2="40" y2="75" stroke="#50d47722" strokeWidth="0.5" />
        <line x1="5" y1="40" x2="75" y2="40" stroke="#50d47722" strokeWidth="0.5" />
        <g className="sweep"><path d="M40 40 L40 5 A35 35 0 0 1 64.7 15.3 Z" fill="url(#sweep)" /></g>
        {/* own heading */}
        <line x1="40" y1="40" x2={40 + 35 * Math.sin((self.hdg * Math.PI) / 180)} y2={40 - 35 * Math.cos((self.hdg * Math.PI) / 180)} stroke="var(--accent)" strokeWidth="0.8" />
        {contacts.map(({ o, d, b }) => {
          const [x, y] = xy(b, d);
          return (
            <g key={o.id}>
              <circle cx={x} cy={y} r="1.6" fill="#7dff9e" />
              <text x={x + 2.5} y={y + 1} className="radar-txt">{o.id}</text>
            </g>
          );
        })}
        <circle cx="40" cy="40" r="1.5" fill="var(--accent)" />
        <text x="40" y="4.2" textAnchor="middle" className="radar-txt">N</text>
      </svg>
      <figcaption className="mono">RADAR · {rangeM / 1000} km · {contacts.length} contact{contacts.length === 1 ? "" : "s"}</figcaption>
    </figure>
  );
}

/** Aircraft altitude over the terrain it has flown across (from telemetry history). */
export function TerrainProfile({ samples }: { samples: Sample[] }) {
  const w = 280, h = 64;
  const pts = samples.filter((s) => s.ground !== undefined);
  if (pts.length < 2) return <div className="profile muted mono">collecting terrain profile…</div>;
  const max = Math.max(...pts.map((s) => s.altMsl)) + 30;
  const min = Math.min(...pts.map((s) => s.ground!)) - 20;
  const X = (i: number) => (i / (pts.length - 1)) * w;
  const Y = (m: number) => h - ((m - min) / (max - min)) * h;
  const ground = `0,${h} ${pts.map((s, i) => `${X(i).toFixed(1)},${Y(s.ground!).toFixed(1)}`).join(" ")} ${w},${h}`;
  const flight = pts.map((s, i) => `${X(i).toFixed(1)},${Y(s.altMsl).toFixed(1)}`).join(" ");
  const last = pts.at(-1)!;
  return (
    <svg className="profile" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <polygon points={ground} fill="#3b3020" stroke="#8a7a50" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <polyline points={flight} fill="none" stroke="var(--info)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      <line x1={w} y1={Y(last.altMsl)} x2={w} y2={Y(last.ground!)} stroke="var(--accent)" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Track speeds for a skid-steer tracked vehicle from forward speed and yaw rate. */
export function trackSpeeds(v: VehicleState, trackWidthM = 1.56): [number, number] {
  const ms = v.spd / 3.6;
  const dv = ((v.imu.yawRate * Math.PI) / 180) * (trackWidthM / 2);
  return [(ms + dv) * 3.6, (ms - dv) * 3.6]; // left, right (km/h)
}

export function routeLengthM(path: LonLat[] | [number, number, number][] | undefined): number {
  if (!path) return 0;
  let s = 0;
  for (let i = 1; i < path.length; i++) s += haversineM(path[i - 1] as LonLat, path[i] as LonLat);
  return s;
}
