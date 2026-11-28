import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PMTiles } from "pmtiles";
import { PNG } from "pngjs";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";

const maps = new URL("../../web/public/maps/", import.meta.url);
function archive(name: string) {
  const data = readFileSync(new URL(`${name}.pmtiles`, maps));
  return new PMTiles({
    getKey: () => name,
    getBytes: async (offset, length) => ({ data: Uint8Array.from(data.subarray(offset, offset + length)).buffer }),
  });
}

test("bundled basemap decodes offline with real corridor roads, water and boundary", async () => {
  const map = archive("corridor");
  const header = await map.getHeader();
  assert.equal(header.tileType, 1);
  assert.equal(header.maxZoom, 13);
  const metadata = await map.getMetadata();
  assert.match(String((metadata as { attribution: string }).attribution), /OpenStreetMap/);
  const tile = await map.getZxy(9, 291, 163);
  assert.ok(tile);
  const decoded = new VectorTile(new Pbf(new Uint8Array(tile.data)));
  for (const layer of ["roads", "water", "boundary"]) assert.ok(decoded.layers[layer]?.length > 0, `missing ${layer}`);
  const outside = await map.getZxy(9, 1, 1);
  assert.equal(outside, undefined);
});

test("offline terrain retains the source Terrarium pixels and provides overview zooms", async () => {
  const terrain = archive("terrain");
  const tile = await terrain.getZxy(12, 2331, 1305);
  assert.ok(tile);
  const original = PNG.sync.read(readFileSync(new URL("../../../data/dem/12-2331-1305.png", import.meta.url)));
  assert.deepEqual(PNG.sync.read(Buffer.from(tile.data)).data, original.data);
  assert.ok(await terrain.getZxy(6, Math.floor(2331 / 64), Math.floor(1305 / 64)));
});

test("offline style has no external glyph, sprite or tile dependency", () => {
  const style = JSON.parse(readFileSync(new URL("style.json", maps), "utf8"));
  assert.equal(style.version, 8);
  assert.equal(style.sources.corridor.url, "pmtiles://corridor.pmtiles");
  assert.equal(style.glyphs, undefined);
  assert.equal(style.sprite, undefined);
  assert.doesNotMatch(JSON.stringify(style), /https?:\/\//);
});
