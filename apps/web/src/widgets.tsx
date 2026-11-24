// Small SVG instruments for the telemetry panel.

/** Line of the last N values, scaled to [min, max]. */
export function Sparkline({ values, min = 0, max = 1, color, height = 34 }: {
  values: number[]; min?: number; max?: number; color: string; height?: number;
}) {
  const w = 240;
  if (values.length < 2) return <svg className="spark" viewBox={`0 0 ${w} ${height}`} />;
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = height - 2 - ((Math.min(max, Math.max(min, v)) - min) / span) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `0,${height} ${pts.join(" ")} ${w},${height}`;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none">
      <polygon points={area} fill={color} opacity={0.12} />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Circular gauge 0..1 with the value in the middle. */
export function Ring({ value, color, label, sub }: { value: number; color: string; label: string; sub: string }) {
  const r = 30, c = 2 * Math.PI * r;
  return (
    <svg className="ring" viewBox="0 0 80 80">
      <circle cx="40" cy="40" r={r} fill="none" stroke="var(--surface-2)" strokeWidth="6" />
      <circle
        cx="40" cy="40" r={r} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round"
        strokeDasharray={`${c * Math.max(0, Math.min(1, value))} ${c}`} transform="rotate(-90 40 40)"
      />
      <text x="40" y="42" textAnchor="middle" className="ring-value">{label}</text>
      <text x="40" y="55" textAnchor="middle" className="ring-sub">{sub}</text>
    </svg>
  );
}

/** Compass rose with a heading needle. */
export function Compass({ heading }: { heading: number }) {
  const ticks = Array.from({ length: 36 }, (_, i) => i * 10);
  return (
    <svg className="ring" viewBox="0 0 80 80">
      <circle cx="40" cy="40" r="33" fill="none" stroke="var(--surface-2)" strokeWidth="1" />
      {ticks.map((d) => (
        <line
          key={d} x1="40" y1={d % 90 === 0 ? 5 : 8} x2="40" y2="11"
          stroke={d % 90 === 0 ? "var(--text)" : "var(--line)"} strokeWidth={d % 90 === 0 ? 1.5 : 1}
          transform={`rotate(${d} 40 40)`}
        />
      ))}
      <text x="40" y="20" textAnchor="middle" className="ring-sub">N</text>
      <g transform={`rotate(${heading} 40 40)`} style={{ transition: "transform 0.2s linear" }}>
        <path d="M40 16 L45 42 L40 38 L35 42 Z" fill="var(--accent)" />
        <path d="M40 64 L44 44 L40 46 L36 44 Z" fill="var(--line)" />
      </g>
      <circle cx="40" cy="40" r="2.5" fill="var(--bg)" stroke="var(--accent)" />
    </svg>
  );
}

/** Five signal bars. */
export function Bars({ value }: { value: number }) {
  const n = Math.round(value * 5);
  return (
    <span className="sigbars">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className={i < n ? "on" : ""} style={{ height: 4 + i * 3 }} />
      ))}
    </span>
  );
}
