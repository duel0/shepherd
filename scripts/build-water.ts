// Simplifies waterways downloaded from OSM Nominatim (data/raw/<name>.geojson) into data/water/<name>.json:
//   { name, path: [lon, lat][], lengthM }   — used by USV river patrols.
// Download: curl "https://nominatim.openstreetmap.org/search?q=Merkys&viewbox=24.90,54.50,25.55,54.10&bounded=1&format=geojson&polygon_geojson=1&limit=1"
import { readFileSync, writeFileSync } from "node:fs";
import { CORRIDOR_BBOX, haversineM, polylineLengthM, type LonLat } from "../packages/shared/src/geo.ts";

const name = process.argv[2] ?? "merkys";
const gj = JSON.parse(readFileSync(`data/raw/${name}.geojson`, "utf8"));
const g = gj.features[0].geometry;
const lines: LonLat[][] = g.type === "MultiLineString" ? g.coordinates : [g.coordinates];
const [w, s, e, n] = CORRIDOR_BBOX;
const inside = lines.map((l) => l.filter(([x, y]) => x >= w && x <= e && y >= s && y <= n)).sort((a, b) => b.length - a.length)[0];

// Douglas–Peucker with a metric tolerance.
function simplify(pts: LonLat[], tolM: number): LonLat[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts.at(-1)!];
  let max = 0, idx = 0;
  const ab = haversineM(a, b) || 1;
  for (let i = 1; i < pts.length - 1; i++) {
    // distance from point to segment via triangle area (good enough at this scale)
    const pa = haversineM(pts[i], a), pb = haversineM(pts[i], b);
    const sp = (pa + pb + ab) / 2;
    const d = (2 * Math.sqrt(Math.max(0, sp * (sp - pa) * (sp - pb) * (sp - ab)))) / ab;
    if (d > max) { max = d; idx = i; }
  }
  if (max <= tolM) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), tolM).slice(0, -1), ...simplify(pts.slice(idx), tolM)];
}
const path = simplify(inside, 8).map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5] as LonLat);
const lengthM = Math.round(polylineLengthM(path));
writeFileSync(`data/water/${name}.json`, JSON.stringify({ name, path, lengthM }));
console.log(`data/water/${name}.json: ${inside.length} → ${path.length} points, ${(lengthM / 1000).toFixed(1)} km`);
