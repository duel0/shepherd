// Converts the raw OSM download into a compact routable graph: data/roads.json
//   nodes: [lon, lat][]          (rounded to ~1 m)
//   edges: [a, b, lengthM, roadClass, roughness 0–3][]   (roughness from surface / tracktype / smoothness)
// Only nodes that are junctions or way endpoints are kept as graph nodes; the
// shape points between them go into edge geometry so routes still follow the road.
import { readFileSync, writeFileSync } from "node:fs";
import { ROAD_CLASSES, haversineM, roughnessOf, type RoadClass, type RoadGraph } from "../packages/shared/src/geo.ts";

type OsmWay = { id: number; nodes: number[]; geometry: { lat: number; lon: number }[]; tags: Record<string, string> };
const raw = JSON.parse(readFileSync("data/raw/roads-osm.json", "utf8")) as { elements: OsmWay[] };
const ways = raw.elements.filter((w) => Array.isArray(w.nodes));

// Count how many ways use each OSM node: >1 means a junction.
const uses = new Map<number, number>();
for (const w of ways) for (const id of w.nodes) uses.set(id, (uses.get(id) ?? 0) + 1);

const nodeIndex = new Map<number, number>();
const nodes: [number, number][] = [];
const r6 = (x: number) => Math.round(x * 1e5) / 1e5;
const idx = (osmId: number, lon: number, lat: number) => {
  let i = nodeIndex.get(osmId);
  if (i === undefined) {
    i = nodes.length;
    nodes.push([r6(lon), r6(lat)]);
    nodeIndex.set(osmId, i);
  }
  return i;
};

const edges: RoadGraph["edges"] = [];
const shapes: RoadGraph["shapes"] = [];
for (const w of ways) {
  const cls = w.tags.highway as RoadClass;
  const c = ROAD_CLASSES.indexOf(cls);
  if (c < 0 || w.nodes.length !== w.geometry.length) continue;
  let start = 0;
  let len = 0;
  let shape: [number, number][] = [];
  for (let k = 1; k < w.nodes.length; k++) {
    const a = w.geometry[k - 1], b = w.geometry[k];
    len += haversineM([a.lon, a.lat], [b.lon, b.lat]);
    const last = k === w.nodes.length - 1;
    const junction = (uses.get(w.nodes[k]) ?? 0) > 1;
    if (!last && !junction) {
      shape.push([r6(b.lon), r6(b.lat)]);
      continue;
    }
    const s = w.geometry[start];
    const ia = idx(w.nodes[start], s.lon, s.lat);
    const ib = idx(w.nodes[k], b.lon, b.lat);
    if (ia !== ib) {
      edges.push([ia, ib, Math.round(len), c, roughnessOf(w.tags)]);
      shapes.push(shape);
    }
    start = k;
    len = 0;
    shape = [];
  }
}

const graph: RoadGraph = { classes: [...ROAD_CLASSES], nodes, edges, shapes };
writeFileSync("data/roads.json", JSON.stringify(graph));
const km = edges.reduce((s, e) => s + e[2], 0) / 1000;
console.log(`data/roads.json: ${nodes.length} nodes, ${edges.length} edges, ${km.toFixed(0)} km of road`);
