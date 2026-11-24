// Builds data/graphics/frontier.json from data/raw/lithuania.geojson (OSM/Nominatim, simplified):
//   border: the LT–BY border through the corridor
//   flot:   forward line of own troops, ~1 km inside the border
// Download: curl "https://nominatim.openstreetmap.org/search?q=Lithuania&format=geojson&polygon_geojson=1&polygon_threshold=0.002&featureType=country&limit=1"
import { readFileSync, writeFileSync } from "node:fs";
import { bearingDeg, destination, type LonLat } from "../packages/shared/src/geo.ts";

const gj = JSON.parse(readFileSync("data/raw/lithuania.geojson", "utf8"));
const g = gj.features[0].geometry;
const ring: LonLat[] = (g.type === "MultiPolygon" ? g.coordinates.map((p: LonLat[][]) => p[0]).sort((a: LonLat[], b: LonLat[]) => b.length - a.length)[0] : g.coordinates[0]);
const [W, S, E, N] = [24.85, 54.05, 25.75, 54.55];
const inBox = (p: LonLat) => p[0] >= W && p[0] <= E && p[1] >= S && p[1] <= N;

// Longest contiguous run of ring points inside the box (the ring may wrap around index 0).
const doubled = [...ring, ...ring];
let best: LonLat[] = [], cur: LonLat[] = [];
for (const p of doubled) {
  if (inBox(p)) { cur.push(p); if (cur.length > best.length && cur.length <= ring.length) best = [...cur]; }
  else cur = [];
}
const border = best.map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5] as LonLat);

// FLOT: push each border point 1 km towards the interior of the corridor, then thin it out.
const interior: LonLat = [25.1, 54.38];
const flot = border
  .filter((_, i) => i % 3 === 0 || i === border.length - 1)
  .map((p) => destination(p, bearingDeg(p, interior), 1000))
  .map(([x, y]) => [Math.round(x * 1e5) / 1e5, Math.round(y * 1e5) / 1e5] as LonLat);

writeFileSync("data/graphics/frontier.json", JSON.stringify({ border, flot }));
console.log(`data/graphics/frontier.json: border ${border.length} pts, FLOT ${flot.length} pts`);
