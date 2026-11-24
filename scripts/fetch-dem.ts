// Downloads elevation tiles (Terrarium encoding, AWS Terrain Tiles / Mapzen, open data)
// covering the corridor into data/dem/. Usage: npm run fetch:dem
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { CORRIDOR_BBOX } from "../packages/shared/src/geo.ts";

export const DEM_ZOOM = 12;
const lon2x = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
const [w, s, e, n] = CORRIDOR_BBOX;
const [x0, x1, y0, y1] = [lon2x(w, DEM_ZOOM), lon2x(e, DEM_ZOOM), lat2y(n, DEM_ZOOM), lat2y(s, DEM_ZOOM)];
mkdirSync("data/dem", { recursive: true });
let n_ = 0;
for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
  const file = `data/dem/${DEM_ZOOM}-${x}-${y}.png`;
  if (existsSync(file)) continue;
  const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${DEM_ZOOM}/${x}/${y}.png`);
  if (!res.ok) throw new Error(`${res.status} for ${x}/${y}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  n_++;
}
console.log(`DEM z${DEM_ZOOM}: x ${x0}-${x1}, y ${y0}-${y1} (${(x1 - x0 + 1) * (y1 - y0 + 1)} tiles, ${n_} downloaded)`);
