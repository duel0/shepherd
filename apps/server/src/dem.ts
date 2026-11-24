// Terrain elevation from Terrarium-encoded tiles in data/dem/ (z12, ≈22 m/px at 54°N).
// elevation = R*256 + G + B/256 − 32768 metres.
import { readdirSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import type { LonLat } from "@shepherd/shared";

export class Dem {
  private tiles = new Map<string, Float32Array>();
  private z = 12;

  constructor(dir: string) {
    for (const f of readdirSync(dir)) {
      const m = f.match(/^(\d+)-(\d+)-(\d+)\.png$/);
      if (!m) continue;
      this.z = Number(m[1]);
      const png = PNG.sync.read(readFileSync(`${dir}/${f}`));
      const h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) {
        const o = i * 4;
        h[i] = png.data[o] * 256 + png.data[o + 1] + png.data[o + 2] / 256 - 32768;
      }
      this.tiles.set(`${m[2]}/${m[3]}`, h);
    }
  }

  get size() { return this.tiles.size; }

  private px(x: number, y: number): number {
    const tx = Math.floor(x / 256), ty = Math.floor(y / 256);
    const t = this.tiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    return t[(Math.floor(y) - ty * 256) * 256 + (Math.floor(x) - tx * 256)];
  }

  /** Bilinear elevation in metres above sea level; NaN outside the downloaded area. */
  elevation([lon, lat]: LonLat): number {
    const n = 2 ** this.z * 256;
    const x = ((lon + 180) / 360) * n - 0.5;
    const r = (lat * Math.PI) / 180;
    const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const a = this.px(x0, y0), b = this.px(x0 + 1, y0), c = this.px(x0, y0 + 1), d = this.px(x0 + 1, y0 + 1);
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
  }
}
