// Rebuild bundled corridor maps entirely from repository data; no network access.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import GeoJSONVT from "geojson-vt";
import vtpbf from "vt-pbf";
import { zxyToTileId } from "pmtiles";
import { PNG } from "pngjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = `${root}apps/web/public/maps/`;
const bbox = [24.9, 54.1, 25.55, 54.5];
mkdirSync(output, { recursive: true });
const json = (path) => JSON.parse(readFileSync(`${root}${path}`, "utf8"));

// Minimal PMTiles v3 writer for these small archives: a single gzip root directory,
// Hilbert-ordered, gzip-compressed tiles, no leaf directories or deduplication.
// Format: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
function archive(name, tiles, tileType, minzoom, maxzoom, metadata) {
  tiles.sort((a, b) => a.id - b.id);
  const bytes = [];
  const varint = (value) => {
    while (value >= 128) { bytes.push((value % 128) | 128); value = Math.floor(value / 128); }
    bytes.push(value);
  };
  varint(tiles.length);
  let previous = 0;
  for (const tile of tiles) { varint(tile.id - previous); previous = tile.id; }
  for (const tile of tiles) varint(1); // one addressed tile per entry
  for (const tile of tiles) varint(tile.data.length);
  for (let i = 0; i < tiles.length; i++) varint(i === 0 ? 1 : 0); // contiguous offsets
  const directory = gzipSync(Buffer.from(bytes));
  if (127 + directory.length > 16384) throw new Error("Root directory needs a leaf directory");
  const meta = gzipSync(Buffer.from(JSON.stringify(metadata)));
  const header = Buffer.alloc(127);
  header.write("PMTiles"); header[7] = 3;
  const u64 = (offset, value) => header.writeBigUInt64LE(BigInt(value), offset);
  const dataOffset = 127 + directory.length + meta.length;
  u64(8, 127); u64(16, directory.length);
  u64(24, 127 + directory.length); u64(32, meta.length);
  u64(40, dataOffset); u64(48, 0); u64(56, dataOffset);
  u64(64, tiles.reduce((sum, tile) => sum + tile.data.length, 0));
  for (const offset of [72, 80, 88]) u64(offset, tiles.length);
  header[96] = 1; header[97] = 2; header[98] = 2; header[99] = tileType;
  header[100] = minzoom; header[101] = maxzoom;
  bbox.forEach((value, i) => header.writeInt32LE(Math.round(value * 1e7), 102 + i * 4));
  header[118] = 10;
  header.writeInt32LE(Math.round((bbox[0] + bbox[2]) / 2 * 1e7), 119);
  header.writeInt32LE(Math.round((bbox[1] + bbox[3]) / 2 * 1e7), 123);
  const result = Buffer.concat([header, directory, meta, ...tiles.map((tile) => tile.data)]);
  writeFileSync(`${output}${name}.pmtiles`, result);
  console.log(`${name}: ${tiles.length} tiles, ${(result.length / 1024 / 1024).toFixed(2)} MiB`);
}

const graph = json("data/roads.json");
const line = (coordinates, properties = {}) => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
const layers = {
  roads: graph.edges.map(([a, b, , cls], i) => line([graph.nodes[a], ...graph.shapes[i], graph.nodes[b]], { class: graph.classes[cls] })),
  water: readdirSync(`${root}data/water`).filter((name) => name.endsWith(".json")).map((name) => {
    const water = json(`data/water/${name}`); return line(water.path, { name: water.name });
  }),
  boundary: [line(json("data/graphics/frontier.json").border)],
};
const indexes = Object.fromEntries(Object.entries(layers).map(([name, features]) => [name,
  new GeoJSONVT({ type: "FeatureCollection", features }, { maxZoom: 13, tolerance: 2, extent: 4096, buffer: 64 }),
]));
const tileX = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const tileY = (lat, z) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
const vectors = [];
for (let z = 6; z <= 13; z++) {
  for (let x = tileX(bbox[0], z); x <= tileX(bbox[2], z); x++) {
    for (let y = tileY(bbox[3], z); y <= tileY(bbox[1], z); y++) {
      const tileLayers = Object.fromEntries(Object.entries(indexes).map(([name, index]) => [name, index.getTile(z, x, y)]).filter(([, tile]) => tile?.features.length));
      if (Object.keys(tileLayers).length) vectors.push({ id: zxyToTileId(z, x, y), data: gzipSync(vtpbf.fromGeojsonVt(tileLayers, { version: 2 })) });
    }
  }
}
archive("corridor", vectors, 1, 6, 13, {
  name: "SHEPHERD offline corridor", description: "Roads, waterways and border; no live or military data",
  attribution: "© OpenStreetMap contributors · ODbL", vector_layers: Object.keys(layers).map((id) => ({ id, fields: {} })),
});

// Bundle existing Terrarium elevation and build parent tiles for overview zooms.
// Uncovered pixels use a neutral 180 m elevation; no remote fallback is attempted.
let level = new Map(readdirSync(`${root}data/dem`).filter((name) => /^12-\d+-\d+\.png$/.test(name)).map((name) => {
  const [, x, y] = name.slice(0, -4).split("-").map(Number);
  return [`${x}/${y}`, PNG.sync.read(readFileSync(`${root}data/dem/${name}`))];
}));
const terrain = [];
for (let z = 12; z >= 6; z--) {
  for (const [key, png] of level) {
    const [x, y] = key.split("/").map(Number);
    terrain.push({ id: zxyToTileId(z, x, y), data: gzipSync(PNG.sync.write(png)) });
  }
  if (z === 6) break;
  const parents = new Map();
  for (const [key, child] of level) {
    const [x, y] = key.split("/").map(Number);
    const parentKey = `${Math.floor(x / 2)}/${Math.floor(y / 2)}`;
    let parent = parents.get(parentKey);
    if (!parent) {
      parent = new PNG({ width: 256, height: 256 });
      for (let i = 0; i < parent.data.length; i += 4) parent.data.set([128, 180, 0, 255], i);
      parents.set(parentKey, parent);
    }
    for (let py = 0; py < 128; py++) for (let px = 0; px < 128; px++) {
      const source = (py * 2 * 256 + px * 2) * 4;
      const target = (((y % 2) * 128 + py) * 256 + (x % 2) * 128 + px) * 4;
      parent.data.set(child.data.subarray(source, source + 4), target);
    }
  }
  level = parents;
}
archive("terrain", terrain, 2, 6, 12, { name: "Corridor Terrarium elevation", attribution: "Terrain: Mapzen / AWS Terrain Tiles" });
