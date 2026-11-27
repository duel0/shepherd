// Geographic helpers shared by server, web and scripts. Coordinates are [lon, lat] (WGS84).
export type LonLat = [number, number];

/** Corridor bounding box [west, south, east, north]: Rūdninkai → Šalčininkai → Eišiškės. */
export const CORRIDOR_BBOX: [number, number, number, number] = [24.9, 54.1, 25.55, 54.5];

export const ROAD_CLASSES = [
  "motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "track",
] as const;
export type RoadClass = (typeof ROAD_CLASSES)[number];

/**
 * UGV speed per road class on a GOOD surface, km/h (20 km/h reference tracked UGV, night). The segment's surface
 * roughness then lowers it (ROUGH_SPEED): e.g. a track is 16 km/h smooth, 12 rough, 9 very rough.
 */
export const UGV_SPEED_KMH: Record<RoadClass, number> = {
  motorway: 20, trunk: 20, primary: 20, secondary: 18, tertiary: 17, unclassified: 16, residential: 12, track: 16,
};

/**
 * Surface roughness grade of a road segment: 0 smooth (asphalt, concrete), 1 fair (compacted, gravel, grade 1–2 track),
 * 2 rough (unpaved, ground, dirt, grade 3), 3 very rough (grade 4–5, sand, grass, "bad"/"horrible" smoothness).
 * From OpenStreetMap `surface`, `tracktype`, `smoothness`; when untagged, guessed from the road class.
 */
export type Roughness = 0 | 1 | 2 | 3;
export const ROUGHNESS_LABEL = ["smooth", "fair", "rough", "very rough"] as const;
/** Speed multiplier per roughness grade (tracked UGV). */
export const ROUGH_SPEED = [1, 0.9, 0.75, 0.55] as const;
/** Energy multiplier per roughness grade (tracked UGV). */
export const ROUGH_ENERGY = [1, 1.08, 1.2, 1.4] as const;

export function roughnessOf(tags: Record<string, string>): Roughness {
  const sm = tags.smoothness, su = tags.surface, tt = tags.tracktype, hw = tags.highway;
  if (sm === "bad" || sm === "very_bad" || sm === "horrible" || sm === "very_horrible" || sm === "impassable") return 3;
  if (tt === "grade4" || tt === "grade5" || su === "sand" || su === "grass" || su === "mud") return 3;
  if (su === "unpaved" || su === "ground" || su === "dirt" || su === "earth" || tt === "grade3") return 2;
  if (su === "compacted" || su === "gravel" || su === "fine_gravel" || su === "pebblestone" || tt === "grade1" || tt === "grade2") return 1;
  if (su === "asphalt" || su === "paved" || su === "concrete" || su === "paving_stones" || sm === "excellent" || sm === "good") return 0;
  // untagged: main roads are paved, small roads usually not
  return hw === "track" ? 2 : hw === "unclassified" || hw === "residential" ? 1 : 0;
}

export interface RoadGraph {
  classes: string[];
  nodes: LonLat[];
  /** [fromNode, toNode, lengthM, classIndex, roughness 0–3] — undirected (roughness absent in old files = 0) */
  edges: [number, number, number, number, number?][];
  /** intermediate shape points per edge, from → to */
  shapes: LonLat[][];
}

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function haversineM(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Initial bearing a → b in degrees, 0 = north, clockwise. */
export function bearingDeg(a: LonLat, b: LonLat): number {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point at distance m along bearing from origin. */
export function destination(o: LonLat, bearing: number, m: number): LonLat {
  const d = m / R;
  const b = rad(bearing);
  const lat1 = rad(o[1]);
  const lon1 = rad(o[0]);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [deg(lon2), deg(lat2)];
}

export function lerp(a: LonLat, b: LonLat, t: number): LonLat {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function polylineLengthM(path: LonLat[]): number {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += haversineM(path[i - 1], path[i]);
  return s;
}
